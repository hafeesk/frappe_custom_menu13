// e-Invoicing form link buttons for Customer and Supplier (same file loaded for both forms).
if (!window.__einvoice_party_loaded) {
	window.__einvoice_party_loaded = true;

	const PARTY = {
		Customer: { name_field: "customer_name", greeting: __("Dear Customer,") },
		Supplier: { name_field: "supplier_name", greeting: __("Dear Supplier,") },
	};

	// Added on refresh AND again after a short delay, so the buttons survive another
	// script that throws earlier in the refresh chain or calls frm.clear_custom_buttons().
	const add_einvoice_buttons = (frm) => {
		if (!frm || frm.is_new() || !PARTY[frm.doctype]) return;
		try {
			frm.add_custom_button(__("e-Invoicing Form Link"), () => show_link(frm), __("Actions"));
			frm.add_custom_button(__("e-Invoicing Submissions"), () =>
				frappe.set_route("List", "E-Invoicing Customer Master", { [frm.doctype.toLowerCase()]: frm.doc.name }), __("View"));
		} catch (e) {
			console.error("e-Invoicing buttons:", e);
		}
	};

	Object.keys(PARTY).forEach((dt) =>
		frappe.ui.form.on(dt, {
			onload_post_render: add_einvoice_buttons,
			refresh(frm) {
				add_einvoice_buttons(frm);
				setTimeout(() => add_einvoice_buttons(frm), 500);
			},
		})
	);

	// Fallback if another handler throws before ours runs: re-check whenever the form is shown.
	$(document).on("form-refresh", (e, frm) => {
		if (frm && PARTY[frm.doctype]) setTimeout(() => add_einvoice_buttons(frm), 700);
	});

	const show_link = (frm, regenerate = 0) => {
		const party_name = frm.doc[PARTY[frm.doctype].name_field] || frm.doc.name;
		frappe
			.xcall("einvoice_customer_form.api.get_form_link", { party_type: frm.doctype, party: frm.doc.name, regenerate })
			.then((url) => {
				frm.reload_doc();
				const d = new frappe.ui.Dialog({
					title: __("e-Invoicing form link"),
					fields: [
						{ fieldtype: "Data", fieldname: "url", label: __("Private link for {0}", [party_name]), default: url, read_only: 1 },
						{ fieldtype: "HTML", options: `<p class="text-muted small">${__("Anyone with this link can submit data for this {0}. Regenerate it to cancel the old link.", [__(frm.doctype).toLowerCase()])}</p>` },
					],
					primary_action_label: __("Copy"),
					primary_action() {
						frappe.utils.copy_to_clipboard(url);
						d.hide();
					},
					secondary_action_label: __("Email to {0}", [__(frm.doctype).toLowerCase()]),
					secondary_action() {
						d.hide();
						new frappe.views.CommunicationComposer({
							doc: frm.doc,
							frm,
							subject: __("UAE e-Invoicing — Master Data Form"),
							recipients: frm.doc.email_id || "",
							message: `<p>${PARTY[frm.doctype].greeting}</p>
<p>${__("To set up your organisation for UAE e-Invoicing, please complete our master data form and attach your Trade License and Tax Registration Certificate:")}</p>
<p><a href="${url}">${url}</a></p>
<p>${__("It takes about 5 minutes.")}</p>`,
						});
					},
				});
				d.add_custom_action(__("Regenerate link"), () => {
					d.hide();
					frappe.confirm(__("The current link will stop working. Continue?"), () => show_link(frm, 1));
				});
				d.show();
			});
	};
}
