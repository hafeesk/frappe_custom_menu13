/* UAE e-Invoicing — Customer Master Data Form (guest web form) */
/* Frappe v13: this file is injected after web_form.bundle.js, whose frappe.ready
   handler builds the form first, so wait for frappe.web_form instead of after_load. */
/* v13 web forms load Vue's development build, and Frappe's own FilePreview.vue
   passes stroke="3" (a string) to ProgressRing's Number prop. Hide only that warning. */
if (window.Vue && Vue.config) {
	const prev = Vue.config.warnHandler;
	Vue.config.warnHandler = function (msg, vm, trace) {
		if (/Invalid prop: type check failed for prop "(stroke|radius)"/.test(msg)) return;
		if (prev) return prev(msg, vm, trace);
		console.error("[Vue warn]: " + msg + trace);
	};
}

frappe.ready(function () {
	let tries = 0;
	(function wait() {
		const w = frappe.web_form;
		if (w && w.fields_dict && w.fields_dict.legal_name) return init(w);
		if (tries++ < 300) setTimeout(wait, 50); // v13 loads fields async
	})();
});

function init(wf) {
	const key = new URLSearchParams(window.location.search).get("ref") || "";
	const ALLOWED = ["pdf", "jpg", "jpeg", "png"];
	const SECTIONS = [
		{ fn: "sec_company", label: __("Company & registration"), sub: __("As shown on your trade licence or cabinet decision."),
			req: ["issuing_authority", "tl_cd_number", "vat_registered", "tin"] },
		{ fn: "sec_address", label: __("Registered business address"), sub: __("The address on your trade licence or tax registration."),
			req: ["building_name", "street", "area", "emirate", "country"] },
		{ fn: "sec_contact", label: __("Contact details"), sub: __("Who we should contact about e-Invoicing."),
			req: ["email_id"] },
		{ fn: "sec_golive", label: __("e-Invoicing go-live"), sub: __("Your Accredited Service Provider and planned go-live."),
			req: [] },
		{ fn: "sec_attachments", label: __("Attachments"), sub: __("Please attach clear copies of the following. PDF, JPG or PNG, up to 10 MB each."),
			req: ["trade_license_attachment"] },
		{ fn: "sec_declaration", label: __("Declaration"), sub: "",
			req: ["agree_declaration"] },
	];
	let info = { company: {} };

	document.body.classList.add("eicm-page"); // styles: e_invoicing.css (auto-loaded by Frappe)

	const esc = (s) => frappe.utils.escape_html(s == null ? "" : String(s));
	const field = (fn) => wf.fields_dict[fn];
	const sectionEl = (fn) => {
		const s = wf.fields_dict[fn]; // v14: section objects live in fields_dict
		return s && s.wrapper ? $(s.wrapper).closest(".form-section") : $();
	};
	const fileName = (v) => (v || "").split(",data:")[0].split("?")[0];

	// File upload (v13). Guests can't POST to /api/method/upload_file unless
	// "Allow Guests to Upload Files" is on (it silently returns nothing and the
	// Attach control throws). Instead read the file in the browser and send it with
	// the form as "name,data:...": v13's web_form.accept() saves it as a File attached
	// to the new document, and the doctype then makes it private (see on_update).
	const MAX_BYTES = 10 * 1024 * 1024;
	["trade_license_attachment", "trc_attachment"].forEach((fn) => {
		const f = field(fn);
		if (!f) return;
		f.df.options = Object.assign({}, typeof f.df.options === "object" ? f.df.options : {}, {
			disable_file_browser: true,
			as_dataurl: true,
			restrictions: { allowed_file_types: [".pdf", ".jpg", ".jpeg", ".png"] },
			on_success: (file) => {
				if (!file || !file.dataurl) {
					frappe.msgprint(__("The file could not be read. Please try again."));
					return;
				}
				const name = (file.name || "document").replace(/,/g, " ");
				const ext = name.split(".").pop().toLowerCase();
				if (!ALLOWED.includes(ext)) {
					frappe.msgprint(__("Only PDF, JPG or PNG files are accepted."));
					return;
				}
				if (file.file_obj && file.file_obj.size > MAX_BYTES) {
					frappe.msgprint(__("{0} is larger than 10 MB. Please attach a smaller copy.", [esc(name)]));
					return;
				}
				f.set_value(`${name},${file.dataurl}`);
			},
		});
	});

	// Build the page design straight away, so it never depends on the link lookup;
	// the lookup only fills in our company details, the banner and the prefill.
	try {
		build_layout();
	} catch (e) {
		console.error("e-Invoicing form layout:", e);
	}
	if (key) wf.set_value("ref", key);
	toggle_country();
	update_progress();

	frappe.call({
		method: "einvoice_customer_form.api.get_link_info",
		args: { key },
		type: "GET",
		freeze: false,
		callback: (r) => {
			info = (r && r.message) || { valid: false, company: {} };
			if (!info.valid) return render_invalid();
			Object.entries(info.prefill || {}).forEach(([k, v]) => {
				if (field(k) && !wf.get_value(k)) wf.set_value(k, v);
			});
			fill_company();
			toggle_country();
			update_progress();
		},
		error: (r) => console.error("e-Invoicing link lookup failed", r), // keep the designed form
	});

	// ---------- field behaviour ----------
	// v13's wf.on() throws if the field isn't on the form, which would stop this script
	const on = (fn, h) => { if (field(fn) && field(fn).df) wf.on(fn, h); };
	on("tin", (f, value) => {
		const tin = (value || "").replace(/\D/g, "").slice(0, 10);
		if (tin.length === 10) wf.set_value("peppol_participant_id", "0235:" + tin);
	});
	on("trn", (f, value) => {
		const trn = (value || "").replace(/\D/g, "");
		if (trn.length === 15 && !wf.get_value("tin")) wf.set_value("tin", trn.slice(0, 10));
	});
	on("emirate", () => toggle_country());
	on("vat_registered", (f, value) => {
		if (value !== "Yes") {
			wf.set_value("trn", "");
			wf.set_value("trc_attachment", "");
		}
	});
	["trade_license_attachment", "trc_attachment"].forEach((fn) =>
		on(fn, (f, value) => {
			$(f.wrapper || f.$wrapper).toggleClass("eicm-has-file", !!value);
			if (!value) return;
			const ext = fileName(value).split(".").pop().toLowerCase();
			if (!ALLOWED.includes(ext)) {
				wf.set_value(fn, "");
				frappe.msgprint(__("Only PDF, JPG or PNG files are accepted."));
			}
		})
	);

	function toggle_country() {
		const outside = wf.get_value("emirate") === "Outside UAE";
		const f = field("country");
		if (!f) return;
		if (!outside) wf.set_value("country", "United Arab Emirates");
		else if (wf.get_value("country") === "United Arab Emirates") wf.set_value("country", "");
		$(f.input || f.$input).prop("readonly", !outside);
	}

	wf.validate = () => {
		const v = wf.get_values(true) || {};
		const errors = [];
		if (!/^\d{10}$/.test((v.tin || "").trim())) errors.push(__("TIN must be exactly 10 digits."));
		if (v.vat_registered === "Yes" && !(v.trn || "").trim()) errors.push(__("Please enter your TRN, since you are registered with VAT."));
		if (v.vat_registered === "Yes" && !v.trc_attachment) errors.push(__("Please attach your VAT Certificate."));
		if (v.vat_registered === "Yes" && v.trn && !/^\d{15}$/.test(v.trn.replace(/\s/g, ""))) errors.push(__("TRN must be exactly 15 digits."));
		if (v.peppol_participant_id && !/^0235:\d{10}$/.test(v.peppol_participant_id.trim()))
			errors.push(__("Peppol Participant ID must look like 0235:1000011930."));
		const mob = (v.mobile_no || "").replace(/[\s\-()]/g, "");
		if (mob && mob !== "+971" && !/^\+\d{8,15}$/.test(mob))
			errors.push(__("Enter the mobile number with the country code, e.g. +971 50 123 4567."));
		if (!v.agree_declaration) errors.push(__("Please tick the declaration."));
		if (errors.length) {
			frappe.msgprint({ title: __("Please check the form"), message: errors.join("<br>"), indicator: "red" });
			return false;
		}
		return true;
	};

	// ---------- layout ----------
	function build_layout() {
		// v13 markup: <main class="container"> .page-header + div[role=form] > .web-form-wrapper
		const $form = $(".web-form-wrapper").first().closest('[role="form"]');
		$form.addClass("web-form");
		const $head = $(".page-header, .page-header-actions-block, #introduction, [role=form] > hr");

		const $hero = $(`<div class="eicm-hero"><div class="eicm-hero-inner"></div></div>`);
		$head.hide();
		const $container = $(".page_content").first();
		($container.length ? $container : $form).before($hero);

		// two-column shell
		const $shell = $(`<div class="eicm-shell"><aside class="eicm-aside"></aside><main class="eicm-main"></main></div>`);
		$form.before($shell);
		$shell.find(".eicm-main").append($form);
		$shell.on("click", ".eicm-nav", function (e) {
			e.preventDefault();
			const $s = sectionEl($(this).data("sec"));
			if ($s.length) window.scrollTo({ top: $s.offset().top - 20, behavior: "smooth" });
		});

		// section cards with numbers + subtitles
		$form.find(".form-section").addClass("eicm-cont");
		SECTIONS.forEach((s, i) => {
			const $s = sectionEl(s.fn);
			if (!$s.length) return;
			$s.removeClass("eicm-cont").addClass("eicm-section").attr("data-sec", s.fn);
			const $h = $s.find(".section-head").first();
			const title = $h.text().trim() || s.label;
			$h.html(`<span class="eicm-badge">${i + 1}</span><div><div class="eicm-title">${esc(title)}</div>${s.sub ? `<div class="eicm-sub">${s.sub}</div>` : ""}</div>`)
				.addClass("eicm-head").removeClass("collapsible collapsed");
		});

		// unlabelled sections only split columns: move their rows into the card above
		let $card = $();
		$form.find(".form-section").each(function () {
			const $s = $(this);
			if ($s.hasClass("eicm-section")) $card = $s;
			else if ($card.length) {
				$s.children(".section-body").addClass("eicm-sub-body").appendTo($card);
				$s.addClass("eicm-merged");
			}
		});

		// declaration text above the checkbox (company name filled in later)
		const agree = field("agree_declaration");
		if (agree) $(agree.wrapper || agree.$wrapper).before(`<div class="eicm-decl"></div>`);

		// registration type as two cards
		build_reg_cards();

		// footer note beside the submit button
		const $btn = $(".web-form-footer .btn-primary, .web-form .submit-btn").first();
		if ($btn.length && !$(".eicm-foot-note").length)
			$btn.after(`<span class="eicm-foot-note">${__("If your details change afterwards, you can send an updated form through the same link: we keep every form you send.")}</span>`);

		$form.on("change input", "input, select, textarea", () => setTimeout(update_progress, 50));
		$(document).on("click", ".eicm-regcard", () => setTimeout(update_progress, 50));
		setInterval(update_progress, 1500); // catches file uploads

		fill_company();
	}

	// hero text, "our details" sidebar, declaration and banner: re-run once the link lookup answers
	function fill_company() {
		const c = info.company || {};
		const pills = [
			c.submit_by ? `<span class="eicm-pill">📅 ${__("Please submit by")} <b>${esc(c.submit_by)}</b></span>` : "",
			`<span class="eicm-pill">⏱ ${__("About 5 minutes")}</span>`,
			`<span class="eicm-pill">📄 ${__("2 documents · PDF, JPG or PNG")}</span>`,
		].join("");
		$(".eicm-hero-inner").html(`
				${c.logo ? `<div class="eicm-logo"><img src="${esc(c.logo)}" alt=""></div>` : ""}
				<div>
					${c.name ? `<div class="eicm-company">${esc(c.name)}</div>` : ""}
					<h1>${__("UAE e-Invoicing — Customer Master Data Form")}</h1>
					<p>${__("Please complete all fields below and attach the required documents. This information is used to set up your organisation in our e-Invoicing master data under the UAE e-Invoicing framework (UAE Ministry of Finance / Federal Tax Authority), so that invoices can be exchanged and routed correctly.")}</p>
					<div class="eicm-pills">${pills}</div>
				</div>`);
		const $shell = $(".eicm-shell");
		const $form = $shell.find(".eicm-main").children().first();

		// sidebar
		const details = c.name ? `
			<div class="eicm-card eicm-details">
				<h6>${__("Our details, for your records")}</h6>
				<label>${__("Entity")}</label><div>${esc(c.name)}</div>
				${c.tin ? `<label>TIN</label><div>${esc(c.tin)}</div>` : ""}
				${c.trn ? `<label>TRN</label><div>${esc(c.trn)}</div>` : ""}
				${c.peppol ? `<label>${__("Peppol Participant ID")}</label><div>${esc(c.peppol)}</div>` : ""}
			</div>` : "";
		const help = c.support_email ? `
			<div class="eicm-card eicm-help">
				<h6>${__("Need help?")}</h6>
				<p>${__("E-mail")} <a href="mailto:${esc(c.support_email)}">${esc(c.support_email)}</a> ${__("and we will get back to you.")}</p>
			</div>` : "";
		// progress / section-navigation card removed on request
		$shell.find(".eicm-aside").html(`${details}${help}`);
		$shell.toggleClass("eicm-no-aside", !(details || help));

		// previous submission banner
		$(".eicm-banner").remove();
		if (info.last_submitted) {
			$form.before(`<div class="eicm-banner">ℹ️ ${__("We received a form from you on <b>{0}</b> (UAE time). Fill this one in only if something changed: we keep every form you send.", [esc(info.last_submitted)])}</div>`);
		}

		const decl = __("I confirm that the information provided in this form is accurate, complete and current; that I am authorised to submit it on behalf of the organisation named above; and that I will notify {0} of any changes to our tax registration number or business details that may affect e-Invoicing.", [esc(c.name || __("us"))]);
		$(".eicm-decl").html(decl);
	}

	function build_reg_cards() {
		const f = field("registration_type");
		if (!f) return;
		const $w = $(f.wrapper || f.$wrapper);
		const cards = [
			["Trade License (TL)", __("Issued by an economic department or a free zone authority")],
			["Cabinet Decision (CD)", __("Established by a cabinet decision")],
		];
		const $cards = $(`<div class="eicm-regcards">${cards.map(([v, d]) =>
			`<div class="eicm-regcard" data-value="${esc(v)}"><span class="eicm-radio"></span><div><b>${esc(v)}</b><small>${d}</small></div></div>`).join("")}</div>`);
		$w.find(".control-input-wrapper, .control-input").first().hide();
		$w.find(".control-label").first().append(` <span class="eicm-muted">(${__("tick one")})</span>`);
		$w.append($cards);
		const sync = () => $cards.find(".eicm-regcard").each(function () {
			$(this).toggleClass("active", $(this).data("value") === wf.get_value("registration_type"));
		});
		$cards.on("click", ".eicm-regcard", function () {
			wf.set_value("registration_type", $(this).data("value")).then(sync);
		});
		sync();
	}

	function update_progress() {
		let done = 0;
		SECTIONS.forEach((s) => {
			const ok = s.req.every((fn) => {
				const v = wf.get_value(fn);
				return fn === "agree_declaration" ? !!v : v !== undefined && v !== null && String(v).trim() !== "";
			});
			if (ok) done++;
			$(`.eicm-nav[data-sec="${s.fn}"]`).toggleClass("done", ok);
		});
		$(".eicm-bar span").css("width", (done / SECTIONS.length) * 100 + "%");
		$(".eicm-count").html(`<b>${done} ${__("of")} ${SECTIONS.length}</b> ${__("sections complete")}`);
	}

	function render_invalid() {
		const c = info.company || {};
		$(".page-header, .page-header-actions-block").hide();
		$(".web-form-wrapper").first().closest('[role="form"]').replaceWith(`
			<div class="eicm-invalid eicm-card">
				${c.logo ? `<img src="${esc(c.logo)}" alt="" class="eicm-invalid-logo">` : ""}
				<div class="eicm-muted">${__("Secure form")}</div>
				<h2>${__("UAE e-Invoicing — Customer Master Data Form")}</h2>
				<h4>${__("This link is not valid.")}</h4>
				<p>${__("Open the form using the link in the email you received. If it doesn't open, copy the entire link from the email into your browser's address bar.")}</p>
				${c.support_email ? `<p>${__("If the problem continues, email")} <a href="mailto:${esc(c.support_email)}">${esc(c.support_email)}</a>.</p>` : ""}
			</div>`);
	}
}
