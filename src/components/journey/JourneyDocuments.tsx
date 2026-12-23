"use client";
/**
 * Documents, as agreed (j10): one card per document the product needs at this amount. Drop a file on a card or tap
 * to choose one (on a phone, the camera). Statements and payslips ask for the period they cover; business photos ask
 * which angle each one shows. Uploads use the existing resumable upload; every rule stays on the server.
 */
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Camera, Check, FileText, IdCard, PenLine, Receipt, RotateCcw, Store, Upload } from "lucide-react";
import { chunkedUpload } from "@/lib/chunked-upload";
import { photosLeft, type JourneyPhotos } from "@/lib/journey/photos";
import { replacementTarget } from "@/lib/journey/replace";
import { OtherDocuments } from "@/components/OtherDocuments";
export type { JourneyPhotos };
import s from "./screens.module.css";

export interface JourneyDoc {
  code: string;
  label: string;
  detail: string;
  onFile: boolean;
  status: string;
  /** The category can hold more than one file (for example several bank statements). */
  multiple?: boolean;
  /** Current files in this category, so a replacement supersedes the right one. */
  files?: { id: string; filename: string; needsAttention?: boolean; error?: string | null }[];
}
const ICON: Record<string, [React.ReactNode, string]> = {
  BANK_STATEMENT: [<Receipt key="i" />, s.tb],
  PAYSLIP: [<Receipt key="i" />, s.tb],
  BUSINESS_PHOTO: [<Camera key="i" />, s.tr],
  VENDOR_CONFIRMATION: [<Store key="i" />, s.tm],
  VENDOR_INVOICE: [<Store key="i" />, s.tm],
};
const iconFor = (code: string): [React.ReactNode, string] => ICON[code] ?? (/CAC|CERT|ID|REGISTRATION/.test(code) ? [<IdCard key="i" />, s.ts] : /LETTER|MEMO|FORM/.test(code) ? [<PenLine key="i" />, s.tl] : [<FileText key="i" />, s.tp]);

type Phase = { kind: "idle" } | { kind: "uploading"; pct: number } | { kind: "error"; msg: string };

function Card({ applicationId, d, photos }: { applicationId: string; d: JourneyDoc; photos: JourneyPhotos | null }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [angle, setAngle] = useState("");
  const [replaceId, setReplaceId] = useState<string | null>(null);
  const coverage = d.code === "BANK_STATEMENT" || d.code === "PAYSLIP";
  const photo = d.code === "BUSINESS_PHOTO";
  const files = d.files ?? [];
  const target = photo ? "" : replacementTarget(files, replaceId);
  const adding = !!d.multiple && !photo && files.length > 0 && target === "";
  const upload = (f: File) => {
    if (coverage && (!from || !to)) return setPhase({ kind: "error", msg: "Enter the period the file covers first." });
    if (photo && !angle) return setPhase({ kind: "error", msg: "Choose what the photo shows first." });
    const fields: Record<string, string> = {};
    if (coverage) Object.assign(fields, { coverageFrom: from, coverageTo: to });
    if (photo) fields.photoCategory = angle;
    if (target) fields.replacesDocumentId = target;
    setPhase({ kind: "uploading", pct: 0 });
    void chunkedUpload({ file: f, target: "APPLICATION", targetId: applicationId, category: d.code, fields, onProgress: (pct) => setPhase({ kind: "uploading", pct }) }).then((r) => {
      if (input.current) input.current.value = "";
      if (!r.ok && r.expired) {
        window.location.replace(`/session-expired?reason=IDLE_TIMEOUT&next=${encodeURIComponent(location.pathname + location.search)}`);
        return;
      }
      if (r.ok) {
        setPhase({ kind: "idle" });
        setAngle("");
        setReplaceId(null);
        router.refresh();
      } else if (r.cancelled) setPhase({ kind: "idle" });
      else setPhase({ kind: "error", msg: r.error });
    });
  };
  const missingAngles = photos ? photosLeft(photos) : 0;
  const ok = photo && photos ? d.onFile && missingAngles === 0 : d.onFile;
  const [icon, tint] = iconFor(d.code);
  const busy = phase.kind === "uploading";
  return (
    <div
      className={`${s.dc} ${ok ? s.dcOk : ""}`}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        const f = e.dataTransfer.files?.[0];
        if (f) upload(f);
      }}
    >
      <div className={s.h}>
        <div className={`${s.dti} ${tint}`}>{icon}</div>
        {ok ? (
          <span className={`${s.badge} ${s.bMint}`}>
            <Check aria-hidden="true" /> Uploaded
          </span>
        ) : d.onFile && photo ? (
          <span className={`${s.badge} ${s.bAmber}`}>{missingAngles} more</span>
        ) : (
          <span className={`${s.badge} ${d.status === "REJECTED" || d.status === "EXPIRED" ? s.bRed : s.bAmber}`}>{d.status === "REJECTED" ? "Rejected" : d.status === "EXPIRED" ? "Expired" : "Needed"}</span>
        )}
      </div>
      <b>{d.label}</b>
      <span className={s.s}>{d.detail}</span>
      {photo && photos && (
        <div className={s.slots} aria-label="Photo angles">
          {Array.from({ length: photos.required }, (_, i) => (
            <i key={`a${i}`} className={i < photos.distinct ? s.has : undefined} title={i < photos.distinct ? "Angle on file" : "Angle needed"} />
          ))}
          {photos.rmPhotoRequired && <i className={photos.rmPhotoPresent ? s.has : undefined} style={photos.rmPhotoPresent ? undefined : { borderColor: "#b9ccf0" }} title={photos.rmPhotoPresent ? "You with the business: on file" : "You with the business: needed"} />}
        </div>
      )}
      {coverage && (
        <div className={s.meta}>
          <input type="date" aria-label={`${d.label}: covers from`} value={from} onChange={(e) => setFrom(e.target.value)} />
          <input type="date" aria-label={`${d.label}: covers to`} value={to} onChange={(e) => setTo(e.target.value)} />
        </div>
      )}
      {photo && photos && (
        <select aria-label="What the photo shows" value={angle} onChange={(e) => setAngle(e.target.value)} className={s.meta} style={{ display: "block", border: "1.5px solid #e6e2d6", borderRadius: 10, height: 34, fontSize: 12, padding: "0 8px" }}>
          <option value="">What does the photo show?</option>
          {photos.angles.map((a) => (
            <option key={a.code} value={a.code}>
              {a.label}
              {a.has ? " (on file)" : ""}
            </option>
          ))}
        </select>
      )}
      {d.multiple && !photo && files.length > 0 && (
        <select aria-label={`${d.label}: file to replace`} value={target} onChange={(e) => setReplaceId(e.target.value)} className={s.meta} style={{ display: "block", border: "1.5px solid #e6e2d6", borderRadius: 10, height: 34, fontSize: 12, padding: "0 8px" }}>
          {files.map((f) => (
            <option key={f.id} value={f.id}>
              Replaces {f.filename}
              {f.needsAttention ? " (needs attention)" : ""}
            </option>
          ))}
          <option value="">Add another file</option>
        </select>
      )}
      {files.filter((f) => f.error).map((f) => (
        <span key={f.id} className={s.err} role="alert">
          {f.filename}: {f.error}
        </span>
      ))}
      {phase.kind === "error" && (
        <span className={s.err} role="alert">
          {phase.msg}
        </span>
      )}
      <label className={s.drop}>
        <input ref={input} type="file" accept={photo ? "image/*" : ".pdf,.png,.jpg,.jpeg,.docx,.xlsx"} capture={photo ? "environment" : undefined} disabled={busy} onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} aria-label={`Upload ${d.label}`} />
        {busy ? (
          <span className={s.progress}>Uploading {Math.round((phase as { pct: number }).pct)}%</span>
        ) : adding ? (
          <>
            <Upload aria-hidden="true" /> Add file
          </>
        ) : ok ? (
          <>
            <RotateCcw aria-hidden="true" /> Replace
          </>
        ) : (
          <>
            <Upload aria-hidden="true" /> Drop file or tap
          </>
        )}
      </label>
    </div>
  );
}

export function JourneyDocuments({ applicationId, eye, docs, photos, canAddOther }: { applicationId: string; eye: string; docs: JourneyDoc[]; photos: JourneyPhotos | null; canAddOther?: boolean }) {
  const left = docs.filter((d) => (d.code === "BUSINESS_PHOTO" && photos ? !d.onFile || photosLeft(photos) > 0 : !d.onFile)).length;
  return (
    <>
      <div className={s.head}>
        <div>
          <div className={s.eye}>{eye}</div>
          <h1 className={s.q}>Upload the documents</h1>
        </div>
        {left > 0 ? <span className={`${s.badge} ${s.bAmber}`} style={{ fontSize: 13 }}>{left} to go</span> : <span className={`${s.badge} ${s.bMint}`} style={{ fontSize: 13 }}>All in</span>}
      </div>
      <div className={s.docs}>
        {docs.map((d) => (
          <Card key={d.code} applicationId={applicationId} d={d} photos={d.code === "BUSINESS_PHOTO" ? photos : null} />
        ))}
      </div>
      {canAddOther && <OtherDocuments applicationId={applicationId} />}
    </>
  );
}
