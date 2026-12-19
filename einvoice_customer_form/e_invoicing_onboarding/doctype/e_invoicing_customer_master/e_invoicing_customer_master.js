frappe.ui.form.on("E-Invoicing Customer Master", {
	refresh(frm) {
		if (frm.is_new() || !(frm.doc.customer || frm.doc.supplier)) return;
		const party_type = frm.doc.customer ? "Customer" : "Supplier";
		const party = frm.doc.customer || frm.doc.supplier;
		frm.add_custom_button(__("Apply to {0}", [__(party_type)]), () => {
			frappe.confirm(
				__("Update {0} with this TRN, address and contact?", [party]),
				() => frm.call(party_type === "Customer" ? "apply_to_customer" : "apply_to_supplier").then(() => {
					frappe.show_alert({ message: __("{0}, address and contact updated", [__(party_type)]), indicator: "green" });
					frm.reload_doc();
				})
			);
		});
		if (frm.doc.status === "New") {
			frm.add_custom_button(__("Mark Reviewed"), () => frm.set_value("status", "Reviewed").then(() => frm.save()), __("Status"));
			frm.add_custom_button(__("Reject"), () => frm.set_value("status", "Rejected").then(() => frm.save()), __("Status"));
		}
	},
});
