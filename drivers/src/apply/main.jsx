import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Camera, Check, ChevronLeft, FileText, Lock, RotateCcw, TriangleAlert, X } from "lucide-react";
import { LEGAL } from "../../../supabase/functions/_shared/legal.js";
import { checkInfo, latinDigits, STATES } from "../../../supabase/functions/_shared/validate.js";
import { ApplyError, preparePhoto, startSession, submitApplication, uploadPhoto } from "./api.js";
import { TEXT } from "./text.js";
import "./apply.css";

// Kept only in this browser tab, so a phone that reloads the page after using the camera loses nothing.
// Cleared as soon as the application is sent.
const KEY = "fasthawks-application";
const saved = (() => { try { return JSON.parse(sessionStorage.getItem(KEY)) || {}; } catch { return {}; } })();
const EMPTY = { full_name: "", phone: "", email: "", address: "", cdl_number: "", cdl_state: "", cdl_expiration: "", date_of_birth: "", experience: "" };

const dateMask = v => {
  const n = latinDigits(v).replace(/\D/g, "").slice(0, 8);
  return [n.slice(0, 2), n.slice(2, 4), n.slice(4)].filter(Boolean).join("/");
};

function Field({ id, t, error, hint, optional, children }) {
  return (
    <div className={error ? "field bad" : "field"}>
      <label htmlFor={id}>{t[id]}{optional && <span className="opt"> ({t.optional})</span>}</label>
      {children}
      {error ? <p className="msg" id={`${id}-m`} role="alert">{t.err[error] || t.err.server}</p> : hint ? <p className="hint" id={`${id}-m`}>{hint}</p> : null}
    </div>
  );
}

function PhotoCard({ kind, t, photo, onFile, note }) {
  const cam = useRef(null), lib = useRef(null);
  const st = photo?.state;
  const take = e => { const f = e.target.files?.[0]; e.target.value = ""; if (f) onFile(kind, f); };
  return (
    <div className={`photo ${st || ""}`} data-kind={kind}>
      <div className="thumb">{photo?.url ? <img src={photo.url} alt="" /> : st === "done" ? <Check /> : <FileText />}</div>
      <div className="photo-body">
        <b>{t[kind]}</b>
        <span className="photo-state" role="status">
          {st === "busy" ? <><i className="spin" /> {t.uploading}</> : st === "done" ? <><Check /> {t.uploaded}</> : st === "error" ? null : note || t.needed}
        </span>
        {st === "error" && <p className="msg" role="alert">{t.err[photo.error] || t.err.server}</p>}
        {st === "done" && photo.blurry && <p className="blur"><TriangleAlert /> {t.blurry}</p>}
        {st !== "busy" && (
          <div className="photo-btns">
            <button type="button" className={st === "done" ? "small" : "small solid"} onClick={() => cam.current.click()}><Camera /> {st === "done" ? t.replace : t.take}</button>
            <button type="button" className="small" onClick={() => lib.current.click()}>{t.pick}</button>
          </div>
        )}
      </div>
      <input ref={cam} type="file" accept="image/*" capture="environment" hidden onChange={take} />
      <input ref={lib} type="file" accept="image/*" hidden onChange={take} data-lib={kind} />
    </div>
  );
}

function SignaturePad({ t, value, onChange, error }) {
  const ref = useRef(null), last = useRef(null), length = useRef(0);
  useEffect(() => {
    const c = ref.current, r = Math.min(window.devicePixelRatio || 1, 2);
    c.width = c.offsetWidth * r;
    c.height = c.offsetHeight * r;
    const x = c.getContext("2d");
    x.scale(r, r);
    x.lineWidth = 2.4; x.lineCap = "round"; x.lineJoin = "round"; x.strokeStyle = "#0b1f4d";
    if (value) { const i = new Image(); i.onload = () => x.drawImage(i, 0, 0, c.offsetWidth, c.offsetHeight); i.src = value; length.current = 999; }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const at = e => { const b = ref.current.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };
  const move = e => {
    if (!last.current) return;
    const p = at(e), x = ref.current.getContext("2d");
    x.beginPath(); x.moveTo(...last.current); x.lineTo(...p); x.stroke();
    length.current += Math.hypot(p[0] - last.current[0], p[1] - last.current[1]);
    last.current = p;
  };
  const end = () => { if (last.current) { last.current = null; if (length.current > 60) onChange(ref.current.toDataURL("image/png")); } };
  const clear = () => { const c = ref.current; c.getContext("2d").clearRect(0, 0, c.width, c.height); length.current = 0; onChange(""); };
  return (
    <div className={error ? "field bad" : "field"}>
      <div className="sig-head"><label>{t.yourSignature}</label><button type="button" className="text-btn" onClick={clear}><RotateCcw /> {t.clear}</button></div>
      <div className="sig">
        <canvas ref={ref} aria-label={t.signHere} onPointerDown={e => { e.currentTarget.setPointerCapture(e.pointerId); last.current = at(e); }}
          onPointerMove={move} onPointerUp={end} onPointerCancel={end} />
        {!value && <span>{t.signHere}</span>}
      </div>
      {error && <p className="msg" role="alert">{t.err.sign}</p>}
    </div>
  );
}

function LegalSheet({ d, lang, t, name, signature, onSign, onClose }) {
  const hasAr = Boolean(d.body_ar);
  const [show, setShow] = useState(lang === "ar" && hasAr ? "ar" : "en");
  const ar = show === "ar";
  useEffect(() => {
    document.body.style.overflow = "hidden";
    const k = e => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => { document.body.style.overflow = ""; window.removeEventListener("keydown", k); };
  }, [onClose]);
  return (
    <div className="sheet" role="dialog" aria-modal="true" aria-label={ar ? d.title_ar : d.title}>
      <div className="sheet-top">
        <button type="button" className="text-btn" onClick={onClose}><X /> {t.close}</button>
        {hasAr && <button type="button" className="text-btn" onClick={() => setShow(ar ? "en" : "ar")}>{ar ? TEXT.en.showEn : TEXT.en.showAr}</button>}
      </div>
      <div className="sheet-body">
        {!hasAr && t.englishOnly && <p className="help">{t.englishOnly}</p>}
        {ar && t.translationNote && <p className="help">{t.translationNote}</p>}
        <article lang={show} dir={ar ? "rtl" : "ltr"}>
          <h2>{ar ? d.title_ar : d.title}</h2>
          {(ar ? d.body_ar : d.body).split("\n\n").map((p, i) => <p key={i} className={p.length < 24 ? "cap" : ""}>{p}</p>)}
        </article>
      </div>
      <div className="sheet-foot">
        {signature && <div className="sheet-sig"><img src={signature} alt="" /><span dir="ltr">{name}</span></div>}
        <button type="button" className="main" onClick={() => onSign(d, ar ? "ar" : lang === "ar" && !hasAr ? "en" : show)}>{t.agreeSign}</button>
      </div>
    </div>
  );
}

function App() {
  const [lang, setLang] = useState(saved.lang || (/^ar/i.test(navigator.language) ? "ar" : "en"));
  const t = TEXT[lang];
  const [step, setStep] = useState(saved.step || 0);
  const [form, setForm] = useState({ ...EMPTY, ...saved.form });
  const [errors, setErrors] = useState({});
  const [photos, setPhotos] = useState(saved.photos || {});
  const [noMedical, setNoMedical] = useState(saved.noMedical || false);
  const [signature, setSignature] = useState("");
  const [signed, setSigned] = useState({});
  const [open, setOpen] = useState(null);
  const [certified, setCertified] = useState(false);
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const [reference, setReference] = useState("");
  const session = useRef(saved.session || null), starting = useRef(null), sending = useRef(false);

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === "ar" ? "rtl" : "ltr";
    document.title = `${t.title} — FAST HAWKS LLC`;
  }, [lang, t]);

  useEffect(() => {
    if (reference) return sessionStorage.removeItem(KEY);
    const done = Object.fromEntries(Object.entries(photos).filter(([, p]) => p.state === "done").map(([k, p]) => [k, { state: "done", blurry: p.blurry }]));
    try { sessionStorage.setItem(KEY, JSON.stringify({ lang, step, form, photos: done, noMedical, session: session.current })); } catch { /* private mode */ }
  }, [lang, step, form, photos, noMedical, reference]);

  const go = n => { setProblem(""); setStep(n); window.scrollTo(0, 0); };
  const set = (k, v) => {
    setForm(f => ({ ...f, [k]: v }));
    setProblem("");
    if (errors[k]) setErrors(({ [k]: _, ...rest }) => rest);
    // A signature belongs to the name it was given under.
    if (k === "full_name" && Object.keys(signed).length) setSigned({});
  };
  const blur = k => () => { if (form[k]) { const e = checkInfo(form)[k]; setErrors(x => { const { [k]: _, ...rest } = x; return e ? { ...rest, [k]: e } : rest; }); } };
  const input = (k, extra = {}) => ({
    id: k, name: k, value: form[k], onChange: e => set(k, e.target.value), onBlur: blur(k),
    "aria-invalid": errors[k] ? true : undefined, "aria-describedby": `${k}-m`, ...extra
  });

  function finishInfo(e) {
    e.preventDefault();
    const bad = checkInfo(form);
    setErrors(bad);
    const first = Object.keys(EMPTY).find(k => bad[k]);
    if (first) { setProblem("fix"); document.getElementById(first)?.focus(); return; }
    go(1);
  }

  function ensureSession() {
    if (session.current) return Promise.resolve(session.current);
    starting.current ||= startSession().then(s => (session.current = s)).finally(() => { starting.current = null; });
    return starting.current;
  }
  function expire() { session.current = null; setPhotos({}); }

  async function addPhoto(kind, file) {
    setProblem("");
    setPhotos(p => ({ ...p, [kind]: { state: "busy" } }));
    let url;
    try {
      const { blob, blurry } = await preparePhoto(file);
      url = URL.createObjectURL(blob);
      setPhotos(p => ({ ...p, [kind]: { state: "busy", url } }));
      await uploadPhoto(await ensureSession(), kind, blob);
      setPhotos(p => ({ ...p, [kind]: { state: "done", url, blurry } }));
    } catch (e) {
      const code = e instanceof ApplyError ? e.code : "server";
      if (code === "session_expired") { expire(); setProblem(code); return; }
      setPhotos(p => ({ ...p, [kind]: { state: "error", error: code, url } }));
    }
  }

  const needed = ["cdl_front", "cdl_back", ...(noMedical ? [] : ["medical_front"]), "ssn_card"];
  const have = needed.filter(k => photos[k]?.state === "done").length;
  function finishPhotos() {
    if (Object.values(photos).some(p => p.state === "busy")) return setProblem("waitUpload");
    if (have < needed.length) return setProblem("photos");
    go(2);
  }

  const changeSignature = v => { setSignature(v); setSigned({}); setProblem(""); };
  function sign(d, language) {
    setSigned(s => ({ ...s, [d.doc]: { version: d.version, at: new Date().toISOString(), language } }));
    setOpen(null);
    setProblem("");
  }

  async function submit() {
    if (sending.current) return;
    if (!signature) return setProblem("sign");
    if (LEGAL.some(d => !signed[d.doc])) return setProblem("signAll");
    if (!certified) return setProblem("certify");
    sending.current = true;
    setBusy(true);
    setProblem("");
    try {
      const r = await submitApplication({ ...session.current, form, language: lang, no_medical_card: noMedical && !photos.medical_front, certified, signature, signed });
      setReference(r.reference);
      window.scrollTo(0, 0);
    } catch (e) {
      const code = e instanceof ApplyError ? e.code : "server";
      if (code === "check_form") { setErrors(e.fields || {}); setStep(0); setProblem("fix"); }
      else if (code === "session_expired") { expire(); setStep(1); setProblem(code); }
      else if (code === "documents_missing") { setStep(1); setProblem(code); }
      else { if (code === "not_signed") setSigned({}); setProblem(code); }
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  const problemNote = problem && <div className="problem" role="alert">{t.err[problem] || t.err.server}</div>;

  return (
    <>
      <header className="top">
        <div className="brand" dir="ltr"><img src="/drivers/fasthawks.svg" alt="" width="48" height="48" /><b>FAST HAWKS LLC</b></div>
        <div className="langs" role="group" aria-label="Language / اللغة">
          <button type="button" lang="en" aria-pressed={lang === "en"} onClick={() => setLang("en")}>English</button>
          <button type="button" lang="ar" aria-pressed={lang === "ar"} onClick={() => setLang("ar")}>العربية</button>
        </div>
      </header>

      <main>
        {reference ? (
          <section className="finish">
            <span className="done-mark"><Check /></span>
            <h1>{t.doneTitle}</h1>
            <p>{t.doneText}</p>
            <div className="ref"><span>{t.refLabel}</span><strong dir="ltr">{reference}</strong></div>
            <p className="hint">{t.refHint}</p>
          </section>
        ) : (
          <>
            <h1>{t.title}</h1>
            {step === 0 && <p className="lead">{t.intro}</p>}
            <div className="progress" aria-label={t.stepOf(step + 1, 3)}>
              <div className="bars">{t.steps.map((s, i) => <i key={s} className={i <= step ? "on" : ""} />)}</div>
              <span>{t.stepOf(step + 1, 3)}: <b>{t.steps[step]}</b></span>
            </div>

            {step === 0 && (
              <form onSubmit={finishInfo} noValidate>
                <Field id="full_name" t={t} error={errors.full_name} hint={t.full_name_hint}><input {...input("full_name", { dir: "ltr", autoComplete: "name", maxLength: 120 })} /></Field>
                <Field id="phone" t={t} error={errors.phone}><input {...input("phone", { dir: "ltr", type: "tel", inputMode: "tel", autoComplete: "tel", maxLength: 24 })} /></Field>
                <Field id="email" t={t} error={errors.email}><input {...input("email", { dir: "ltr", type: "email", inputMode: "email", autoComplete: "email", autoCapitalize: "none", maxLength: 200 })} /></Field>
                <Field id="address" t={t} error={errors.address} hint={t.address_hint}><input {...input("address", { dir: "ltr", autoComplete: "street-address", maxLength: 300 })} /></Field>
                <div className="two">
                  <Field id="cdl_number" t={t} error={errors.cdl_number}><input {...input("cdl_number", { dir: "ltr", autoComplete: "off", autoCapitalize: "characters", maxLength: 30 })} /></Field>
                  <Field id="cdl_state" t={t} error={errors.cdl_state}>
                    <select {...input("cdl_state")}><option value="">{t.choose}</option>{STATES.map(s => <option key={s}>{s}</option>)}</select>
                  </Field>
                </div>
                <div className="two even">
                  {["cdl_expiration", "date_of_birth"].map(k => (
                    <Field key={k} id={k} t={t} error={errors[k]}>
                      <input {...input(k, { dir: "ltr", inputMode: "numeric", placeholder: t.date_ph, maxLength: 10, autoComplete: k === "date_of_birth" ? "bday" : "off", onChange: e => set(k, dateMask(e.target.value)) })} />
                    </Field>
                  ))}
                </div>
                <Field id="experience" t={t} error={errors.experience} optional><textarea {...input("experience", { rows: 3, dir: form.experience ? "auto" : undefined, placeholder: t.experience_ph, maxLength: 2000 })} /></Field>
                {problemNote}
                <button className="main">{t.next}</button>
              </form>
            )}

            {step === 1 && (
              <section>
                <p className="lead">{t.photosIntro}</p>
                <div className={have === needed.length ? "tally full" : "tally"} role="status"><Check /> {t.progress(have, needed.length)}</div>
                <PhotoCard kind="cdl_front" t={t} photo={photos.cdl_front} onFile={addPhoto} />
                <PhotoCard kind="cdl_back" t={t} photo={photos.cdl_back} onFile={addPhoto} />
                {!noMedical && <PhotoCard kind="medical_front" t={t} photo={photos.medical_front} onFile={addPhoto} />}
                {!noMedical && <PhotoCard kind="medical_back" t={t} photo={photos.medical_back} onFile={addPhoto} note={t.ifAny} />}
                {!photos.medical_front && !photos.medical_back && (
                  <label className="tick"><input type="checkbox" checked={noMedical} onChange={e => { setNoMedical(e.target.checked); setProblem(""); }} /> {t.noMedical}</label>
                )}
                <PhotoCard kind="ssn_card" t={t} photo={photos.ssn_card} onFile={addPhoto} />
                <p className="secure"><Lock /> {t.secure}</p>
                {problemNote}
                <div className="nav"><button type="button" className="back" onClick={() => go(0)}><ChevronLeft /> {t.back}</button><button type="button" className="main" onClick={finishPhotos}>{t.next}</button></div>
              </section>
            )}

            {step === 2 && (
              <section>
                <p className="lead">{t.signIntro}</p>
                <SignaturePad t={t} value={signature} onChange={changeSignature} error={problem === "sign"} />
                <p className="hint">{t.signedBy(form.full_name.trim())}</p>
                <h2>{t.documents}</h2>
                <ul className="docs">
                  {LEGAL.map(d => (
                    <li key={d.doc}>
                      <button type="button" data-doc={d.doc} className={signed[d.doc] ? "doc ok" : "doc"} onClick={() => (signature ? setOpen(d) : setProblem("sign"))}>
                        <span className="doc-text"><b>{lang === "ar" && d.title_ar ? d.title_ar : d.doc === "psp" ? (lang === "ar" ? "إفصاح وتفويض تقرير PSP" : "PSP Driving Record Disclosure and Authorization") : d.title}</b><small>{t.short[d.doc]}</small></span>
                        <span className="doc-act">{signed[d.doc] ? <><Check /> {t.signedOk}</> : t.read}</span>
                      </button>
                    </li>
                  ))}
                </ul>
                <label className="tick"><input type="checkbox" checked={certified} onChange={e => { setCertified(e.target.checked); setProblem(""); }} /> {t.certify}</label>
                {problem !== "sign" && problemNote}
                <div className="nav"><button type="button" className="back" disabled={busy} onClick={() => go(1)}><ChevronLeft /> {t.back}</button><button type="button" className="main" disabled={busy} onClick={submit}>{busy ? <><i className="spin" /> {t.submitting}</> : t.submit}</button></div>
              </section>
            )}
          </>
        )}
      </main>
      <footer dir="ltr">FAST HAWKS LLC · USDOT 3737956 · MC 1322068</footer>
      {open && <LegalSheet d={open} lang={lang} t={t} name={form.full_name.trim()} signature={signature} onSign={sign} onClose={() => setOpen(null)} />}
    </>
  );
}

createRoot(document.getElementById("root")).render(<App />);
