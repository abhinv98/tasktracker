import { Id } from "@/convex/_generated/dataModel";

export const DOCUMENT_KINDS = [
  "id_proof",
  "address_proof",
  "offer_letter",
  "appointment_letter",
  "experience_letter",
  "contract",
  "resume",
  "certificate",
  "payslip",
  "other",
] as const;

export type DocumentKind = (typeof DOCUMENT_KINDS)[number];

export const KIND_LABEL: Record<DocumentKind, string> = {
  id_proof: "ID proof",
  address_proof: "Address proof",
  offer_letter: "Offer letter",
  appointment_letter: "Appointment letter",
  experience_letter: "Experience letter",
  contract: "Contract",
  resume: "Resume",
  certificate: "Certificate",
  payslip: "Payslip",
  other: "Other",
};

/** Mirrors SELF_SERVICE_KINDS in convex/hrDocuments.ts. */
export const SELF_SERVICE_KINDS: DocumentKind[] = [
  "id_proof",
  "address_proof",
  "certificate",
  "other",
];

/** Kinds that usually carry an expiry (passport, visa, licence…). */
export const EXPIRING_KINDS: DocumentKind[] = [
  "id_proof",
  "address_proof",
  "certificate",
  "contract",
];

export const MAX_DOCUMENT_BYTES = 25 * 1024 * 1024;

export function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * POSTs a file to a Convex upload URL and resolves with the storage id.
 * Uses XHR rather than fetch so the caller can show real progress.
 */
export function uploadToStorage(
  uploadUrl: string,
  file: File,
  onProgress?: (percent: number) => void,
): Promise<Id<"_storage">> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", uploadUrl);
    xhr.setRequestHeader(
      "Content-Type",
      file.type || "application/octet-stream",
    );
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && onProgress) {
        onProgress(Math.round((event.loaded / event.total) * 100));
      }
    };
    xhr.onerror = () =>
      reject(
        new Error("The upload failed. Check your connection and try again."),
      );
    xhr.onload = () => {
      if (xhr.status < 200 || xhr.status >= 300) {
        reject(new Error(`The upload was rejected (${xhr.status}).`));
        return;
      }
      try {
        const { storageId } = JSON.parse(xhr.responseText) as {
          storageId: Id<"_storage">;
        };
        resolve(storageId);
      } catch {
        reject(
          new Error("The storage service returned an unexpected response."),
        );
      }
    };
    xhr.send(file);
  });
}

/** Turns a file name into something readable: "aadhaar_card.pdf" → "Aadhaar card". */
export function nameFromFile(file: File) {
  const base = file.name
    .replace(/\.[a-z0-9]+$/i, "")
    .replace(/[_-]+/g, " ")
    .trim();
  return base ? base.charAt(0).toUpperCase() + base.slice(1) : file.name;
}
