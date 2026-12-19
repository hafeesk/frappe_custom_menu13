import os
import re

import frappe
from frappe import _
from frappe.model.document import Document
from frappe.utils import now_datetime, validate_email_address

ALLOWED_EXT = {".pdf", ".jpg", ".jpeg", ".png"}
MAX_FILE_BYTES = 10 * 1024 * 1024
ATTACH_FIELDS = ("trade_license_attachment", "trc_attachment")


class EInvoicingCustomerMaster(Document):
	def before_insert(self):
		self.submitted_on = now_datetime()
		self.status = "New"
		if getattr(frappe.local, "request_ip", None):
			self.submitted_ip = frappe.local.request_ip
		self.resolve_customer()

	def validate(self):
		self.validate_customer()
		self.clean_values()
		self.validate_ids()
		self.validate_address()
		self.validate_contact()
		self.validate_attachments()
		if not self.agree_declaration:
			frappe.throw(_("Please tick the declaration before submitting."))

	def on_update(self):
		self.secure_attachments()

	# ------------------------------------------------------------------
	def secure_attachments(self):
		"""Keep the customer's documents private and readable only by staff.

		v13 web forms save attachments as public Files owned by Guest, and Frappe lets
		anyone open a private File whose owner is Guest. Attach any loose File the
		fields point to, hand it to Administrator and copy public ones to /private/files.
		"""
		from frappe.core.doctype.file.file import delete_file

		urls = {f: self.get(f) for f in ATTACH_FIELDS
			if self.get(f) and self.get(f).startswith(("/files/", "/private/files/"))}
		for field, url in urls.items():
			loose = frappe.db.get_value("File", {"file_url": url, "attached_to_name": ("is", "not set")}, "name")
			if loose:
				frappe.db.set_value("File", loose, {
					"attached_to_doctype": self.doctype, "attached_to_name": self.name,
					"attached_to_field": field}, update_modified=False)

		files = frappe.get_all("File", fields=["name", "file_url", "is_private", "owner"],
			filters={"attached_to_doctype": self.doctype, "attached_to_name": self.name, "is_folder": 0})
		for f in files:
			if f.owner == "Guest":
				frappe.db.set_value("File", f.name, "owner", "Administrator", update_modified=False)
			if f.is_private or not f.file_url:
				continue
			# Copy rather than move: moving can overwrite another customer's private file
			# with the same name. A new private File gets a unique name on disk.
			old = frappe.get_doc("File", f.name)
			new = frappe.get_doc({
				"doctype": "File",
				"file_name": old.file_name,
				"attached_to_doctype": self.doctype,
				"attached_to_name": self.name,
				"attached_to_field": old.attached_to_field,
				"is_private": 1,
				"content": old.get_content(),
			})
			new.flags.ignore_permissions = True
			new.insert()
			new.db_set("owner", "Administrator", update_modified=False)
			frappe.db.sql("delete from `tabFile` where name=%s", old.name)
			if not frappe.db.exists("File", {"file_url": old.file_url}):
				delete_file(old.file_url)
			for field, url in urls.items():
				if url == old.file_url:
					self.db_set(field, new.file_url, update_modified=False)

	def resolve_customer(self):
		"""The Customer or Supplier always comes from the secret ref token, never from browser input."""
		if frappe.session.user == "Guest" or self.ref:
			from einvoice_customer_form.api import party_from_key

			party_type, name = party_from_key(self.ref)
			self.customer = name if party_type == "Customer" else None
			self.supplier = name if party_type == "Supplier" else None

	def validate_customer(self):
		if frappe.session.user == "Guest" and not (self.customer or self.supplier):
			frappe.throw(_("This link is not valid. Please open the form using the link in your email."),
				frappe.PermissionError)

	def clean_values(self):
		for f in ("tin", "trn", "tl_cd_number", "peppol_participant_id"):
			if self.get(f):
				self.set(f, re.sub(r"\s+", "", self.get(f)))
		if self.mobile_no:
			self.mobile_no = re.sub(r"[\s\-()]", "", self.mobile_no)
		if self.emirate and self.emirate != "Outside UAE":
			self.country = "United Arab Emirates"
		if self.asp_status == "No":
			self.asp_name = None
		if self.vat_registered == "No":
			self.trn = None
			self.trc_attachment = None

	def validate_ids(self):
		if not re.fullmatch(r"\d{10}", self.tin or ""):
			frappe.throw(_("TIN must be exactly 10 digits."))
		if self.vat_registered == "Yes" and not self.trn:
			frappe.throw(_("Please enter your Tax Registration Number (TRN), since you are registered with VAT."))
		if self.trn:
			if not re.fullmatch(r"\d{15}", self.trn):
				frappe.throw(_("TRN must be exactly 15 digits."))
			if not self.trn.startswith(self.tin):
				frappe.throw(_("TIN should be the first 10 digits of your TRN."))
		if not self.peppol_participant_id:
			self.peppol_participant_id = f"0235:{self.tin}"
		if not re.fullmatch(r"0235:\d{10}", self.peppol_participant_id):
			frappe.throw(_("Peppol Participant ID must be in the format 0235:TIN, e.g. 0235:1000011930."))

	def validate_address(self):
		if self.emirate == "Outside UAE" and (self.country or "").strip().lower() in ("", "united arab emirates", "uae"):
			frappe.throw(_("Please enter the country, since you chose Outside UAE."))

	def validate_contact(self):
		validate_email_address(self.email_id, throw=True)
		if self.mobile_no in ("+971", "+"):
			self.mobile_no = None
		if self.mobile_no and not re.fullmatch(r"\+\d{8,15}", self.mobile_no):
			frappe.throw(_("Please enter the mobile number with the country code, e.g. +971 50 123 4567."))

	def validate_attachments(self):
		# Web forms (v13) insert the doc first with empty Attach fields, then save the
		# uploaded files and save again: only check files once they are real File URLs.
		first_web_form_insert = self.is_new() and frappe.flags.in_web_form
		for field in ATTACH_FIELDS:
			if field == "trc_attachment" and self.vat_registered != "Yes":
				continue
			url = self.get(field)
			label = self.meta.get_label(field)
			if not url:
				if first_web_form_insert:
					continue
				frappe.throw(_("Please attach: {0}").format(label))
			if url.startswith("data:") or ",data:" in url:
				continue
			ext = os.path.splitext(url.split("?")[0])[1].lower()
			if ext not in ALLOWED_EXT:
				frappe.throw(_("{0}: only PDF, JPG or PNG files are accepted.").format(label))
			size = frappe.db.get_value("File", {"file_url": url}, "file_size")
			if size and int(size) > MAX_FILE_BYTES:
				frappe.throw(_("{0}: the file is larger than 10 MB.").format(label))

	# ------------------------------------------------------------------
	@frappe.whitelist()
	def apply_to_customer(self):
		frappe.only_for(("System Manager", "Accounts Manager", "Sales Manager"))
		if not self.customer:
			frappe.throw(_("No customer is linked to this form."))
		return self.apply_to_party("Customer", self.customer)

	@frappe.whitelist()
	def apply_to_supplier(self):
		frappe.only_for(("System Manager", "Accounts Manager", "Purchase Manager"))
		if not self.supplier:
			frappe.throw(_("No supplier is linked to this form."))
		return self.apply_to_party("Supplier", self.supplier)

	def apply_to_party(self, party_type, party_name):
		"""Copy the submitted data onto the Customer/Supplier, its billing Address and Contact."""
		cust = frappe.get_doc(party_type, party_name)
		if self.trn:
			cust.tax_id = self.trn
		cust.einvoice_tin = self.tin
		cust.einvoice_peppol_id = self.peppol_participant_id
		# einvoicev13 (einvoice_erpgulf) Customer fields, filled only where that app is installed
		reg_types = {"Trade License (TL)": "Commercial/Trade license", "Cabinet Decision (CD)": "Cabinet decision"}
		for field, value in {
			"custom_peppol_id": self.peppol_participant_id,
			"custom_trade_license_number": self.tl_cd_number,
			"custom_legal_registration_identifier_type": reg_types.get(self.registration_type),
			"custom_legal_registration_authority": self.issuing_authority,
		}.items():
			if value and cust.meta.has_field(field):
				cust.set(field, value)
		cust.save()

		country = self.country if frappe.db.exists("Country", self.country) else "United Arab Emirates"
		addr_name = frappe.db.get_value("Dynamic Link",
			{"link_doctype": party_type, "link_name": cust.name, "parenttype": "Address"}, "parent")
		addr = frappe.get_doc("Address", addr_name) if addr_name else frappe.new_doc("Address")
		addr.update({
			"address_title": self.legal_name or cust.get("customer_name") or cust.get("supplier_name"),
			"address_type": "Billing",
			"address_line1": self.building_name,
			"address_line2": self.street,
			"city": self.area or self.emirate,
			"state": self.emirate if self.emirate != "Outside UAE" else None,
			"country": country,
			"email_id": self.email_id,
			"phone": self.mobile_no,
			"is_primary_address": 1,
		})
		if not addr_name:
			addr.append("links", {"link_doctype": party_type, "link_name": cust.name})
		addr.save()

		contact_name = frappe.db.get_value("Contact Email", {"email_id": self.email_id}, "parent")
		contact = frappe.get_doc("Contact", contact_name) if contact_name else frappe.new_doc("Contact")
		if not contact_name:
			contact.first_name = self.contact_person or self.email_id.split("@")[0]
			contact.add_email(self.email_id, is_primary=1)
			if self.mobile_no:
				contact.add_phone(self.mobile_no, is_primary_mobile_no=1)
		if not any(l.link_doctype == party_type and l.link_name == cust.name for l in contact.links):
			contact.append("links", {"link_doctype": party_type, "link_name": cust.name})
		contact.save()

		self.db_set("status", "Applied")
		return {"party_type": party_type, "party": cust.name, "address": addr.name, "contact": contact.name}
