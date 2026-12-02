"use client";

import { useMutation, useQuery } from "convex/react";
import { FunctionReturnType } from "convex/server";
import {
  ExternalLink,
  FileImage,
  FileText,
  FolderOpen,
  MoreHorizontal,
  Pencil,
  Trash2,
  Upload,
} from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";

import { AppSelect } from "@/components/hrms/app-select";
import { EmptyState } from "@/components/hrms/page-header";
import { TONE_CLASS } from "@/components/hrms/status-badge";
import {
  Toolbox,
  ToolboxBody,
  ToolboxFooter,
  ToolboxItem,
  ToolboxSeparator,
  useToolbox,
} from "@/components/hrms/toolbox";
import { Badge } from "@/components/hrms/ui/badge";
import { Button } from "@/components/hrms/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/hrms/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/hrms/ui/dialog";
import { Input } from "@/components/hrms/ui/input";
import { Label } from "@/components/hrms/ui/label";
import { Skeleton } from "@/components/hrms/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/hrms/ui/table";
import { Textarea } from "@/components/hrms/ui/textarea";
import { formatDate, formatDateTime } from "@/lib/hrms/format";
import { cn, errorText } from "@/lib/hrms/utils";
import { api } from "@/convex/_generated/api";
import { Id } from "@/convex/_generated/dataModel";

import {
  DOCUMENT_KINDS,
  DocumentKind,
  EXPIRING_KINDS,
  KIND_LABEL,
  MAX_DOCUMENT_BYTES,
  SELF_SERVICE_KINDS,
  formatBytes,
  nameFromFile,
  uploadToStorage,
} from "./upload";
import { UploadDropzone } from "./upload-dropzone";

type VaultDocument = FunctionReturnType<
  typeof api.hrDocuments.listForEmployee
>[number];

const ACCEPT =
  ".pdf,.png,.jpg,.jpeg,.webp,.doc,.docx,.xls,.xlsx,application/pdf,image/*";

/**
 * Every file on record for one person: uploads by them and uploads by HR.
 * For HR and the person only (the server refuses anyone else, a reporting
 * manager included), so mount it only for them.
 */
export function DocumentVault({ employeeId }: { employeeId: Id<"employees"> }) {
  const viewer = useQuery(api.hrms.me);
  const docs = useQuery(api.hrDocuments.listForEmployee, { employeeId });
  const generateUploadUrl = useMutation(api.hrDocuments.generateUploadUrl);
  const attach = useMutation(api.hrDocuments.attach);

  const isHr = viewer?.role === "hr" || viewer?.role === "admin";
  const isSelf = viewer?.employeeId === employeeId;
  const canUpload = isHr || isSelf;
  const allowedKinds = isHr ? [...DOCUMENT_KINDS] : SELF_SERVICE_KINDS;

  const [kind, setKind] = useState<DocumentKind>("id_proof");
  const [expiresOn, setExpiresOn] = useState("");
  const [progress, setProgress] = useState<number | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  async function handleFiles(files: File[]) {
    const accepted = files.filter((file) => {
      if (file.size > MAX_DOCUMENT_BYTES) {
        toast.error(`${file.name} is over ${formatBytes(MAX_DOCUMENT_BYTES)}.`);
        return false;
      }
      return true;
    });
    if (accepted.length === 0) return;

    setProgress(0);
    let done = 0;
    try {
      for (const [index, file] of accepted.entries()) {
        const uploadUrl = await generateUploadUrl();
        const storageId = await uploadToStorage(uploadUrl, file, (pct) =>
          setProgress(
            Math.round(((index + pct / 100) / accepted.length) * 100),
          ),
        );
        await attach({
          storageId,
          name: nameFromFile(file),
          kind,
          mimeType: file.type || "application/octet-stream",
          size: file.size,
          employeeId,
          expiresOn: expiresOn || undefined,
        });
        done += 1;
      }
      toast.success(
        done === 1 ? "Document added." : `${done} documents added.`,
      );
      setExpiresOn("");
    } catch (error) {
      toast.error(errorText(error, "Upload failed."));
    } finally {
      setProgress(null);
    }
  }

  if (docs === undefined || viewer === undefined) {
    return (
      <Card>
        <CardHeader>
          <Skeleton className="h-5 w-32" />
          <Skeleton className="h-4 w-56" />
        </CardHeader>
        <CardContent className="space-y-2">
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-9 w-full" />
        </CardContent>
      </Card>
    );
  }

  const expiringCount = docs.filter(
    (d) => d.expiry === "soon" || d.expiry === "expired",
  ).length;

  return (
    <Card>
      <CardHeader className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <CardTitle className="text-base">Documents</CardTitle>
          <CardDescription>
            {docs.length === 0
              ? "Nothing on file yet."
              : `${docs.length} file${docs.length === 1 ? "" : "s"}`}
            {expiringCount > 0 && (
              <span className="text-warning-ink">
                {", "}
                {expiringCount} need{expiringCount === 1 ? "s" : ""} renewal
              </span>
            )}
          </CardDescription>
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        {canUpload && (
          <div className="space-y-3 rounded-lg border bg-muted/30 p-3">
            <div className="grid gap-3 sm:grid-cols-[1fr_auto]">
              <div className="space-y-1.5">
                <Label htmlFor="doc-kind" className="text-xs">
                  What is it?
                </Label>
                <AppSelect
                  id="doc-kind"
                  value={kind}
                  onChange={(next) => setKind(next as DocumentKind)}
                  options={allowedKinds.map((k) => ({
                    value: k,
                    label: KIND_LABEL[k],
                  }))}
                />
              </div>
              <div
                className={cn(
                  "space-y-1.5 transition-opacity duration-150",
                  !EXPIRING_KINDS.includes(kind) && "opacity-60",
                )}
              >
                <Label htmlFor="doc-expiry" className="text-xs">
                  Expires on{" "}
                  <span className="font-normal text-muted-foreground">
                    (optional)
                  </span>
                </Label>
                <Input
                  id="doc-expiry"
                  type="date"
                  value={expiresOn}
                  onChange={(e) => setExpiresOn(e.target.value)}
                  className="sm:w-40"
                />
              </div>
            </div>
            <UploadDropzone
              inputRef={inputRef}
              accept={ACCEPT}
              progress={progress}
              onFiles={handleFiles}
              // "ID proof" keeps its capitals mid-sentence; the rest read lower case.
              label={`Drop ${KIND_LABEL[kind].replace(/^(?!ID)./, (c) => c.toLowerCase())} files here or click to choose`}
              hint={`PDF, images or Office files up to ${formatBytes(MAX_DOCUMENT_BYTES)}`}
            />
          </div>
        )}

        {docs.length === 0 ? (
          <EmptyState
            icon={<FolderOpen className="size-5" />}
            title="No documents yet"
            description={
              canUpload
                ? "ID proofs, certificates and HR letters are kept here. Give a file an expiry date to get a reminder before it runs out."
                : "Nothing has been added for this person yet."
            }
            action={
              canUpload ? (
                <Button size="sm" onClick={() => inputRef.current?.click()}>
                  <Upload aria-hidden />
                  Upload a file
                </Button>
              ) : undefined
            }
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Kind</TableHead>
                <TableHead className="text-right">Size</TableHead>
                <TableHead className="hidden md:table-cell">Added by</TableHead>
                <TableHead>Expires</TableHead>
                <TableHead className="w-10">
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {docs.map((doc) => (
                <DocumentRow
                  key={doc._id}
                  doc={doc}
                  canManage={isHr || doc.uploadedBy === viewer?.employeeId}
                  allowedKinds={allowedKinds}
                />
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

function DocumentRow({
  doc,
  canManage,
  allowedKinds,
}: {
  doc: VaultDocument;
  canManage: boolean;
  allowedKinds: DocumentKind[];
}) {
  const remove = useMutation(api.hrDocuments.remove);
  const [confirm, setConfirm] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const Icon = doc.mimeType.startsWith("image/") ? FileImage : FileText;

  async function handleDelete() {
    setDeleting(true);
    try {
      await remove({ documentId: doc._id });
      toast.success(`Deleted "${doc.name}".`);
      setConfirm(false);
    } catch (error) {
      toast.error(errorText(error, "Delete failed."));
    } finally {
      setDeleting(false);
    }
  }

  return (
    <TableRow className="animate-fadeIn">
      <TableCell className="max-w-[220px]">
        <a
          href={doc.url ?? undefined}
          target="_blank"
          rel="noreferrer"
          className="group inline-flex max-w-full items-center gap-2 rounded-sm outline-none"
        >
          <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <span className="truncate font-medium group-hover:underline">
            {doc.name}
          </span>
        </a>
        {doc.note && (
          <div className="truncate pl-6 text-xs text-muted-foreground">
            {doc.note}
          </div>
        )}
      </TableCell>
      <TableCell>
        <Badge
          variant="secondary"
          className={cn("border-transparent", TONE_CLASS.neutral)}
        >
          {KIND_LABEL[doc.kind]}
        </Badge>
      </TableCell>
      <TableCell className="text-right text-muted-foreground tabular-nums">
        {formatBytes(doc.size)}
      </TableCell>
      <TableCell className="hidden md:table-cell">
        <div className="text-sm">{doc.uploadedByName}</div>
        <div className="text-xs text-muted-foreground">
          {formatDateTime(doc.createdAt)}
        </div>
      </TableCell>
      <TableCell>
        <ExpiryCell doc={doc} />
      </TableCell>
      <TableCell>
        <div className="flex items-center justify-end gap-0.5">
          <Button
            variant="ghost"
            size="icon-sm"
            nativeButton={false}
            render={
              <a href={doc.url ?? undefined} target="_blank" rel="noreferrer" />
            }
            aria-label={`Open ${doc.name}`}
          >
            <ExternalLink aria-hidden />
          </Button>
          {canManage && (
            <Toolbox
              title="Edit document"
              width="w-72"
              align="end"
              trigger={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`More for ${doc.name}`}
                >
                  <MoreHorizontal aria-hidden />
                </Button>
              }
            >
              <EditForm doc={doc} allowedKinds={allowedKinds} />
              <ToolboxSeparator />
              <ToolboxItem
                icon={Trash2}
                label="Delete file"
                destructive
                onSelect={() => setConfirm(true)}
              />
            </Toolbox>
          )}
        </div>
        <Dialog open={confirm} onOpenChange={setConfirm}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Delete &ldquo;{doc.name}&rdquo;?</DialogTitle>
              <DialogDescription>
                The file is deleted too. This cannot be undone.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button
                variant="outline"
                onClick={() => setConfirm(false)}
                disabled={deleting}
              >
                Keep it
              </Button>
              <Button
                variant="destructive"
                onClick={handleDelete}
                disabled={deleting}
              >
                {deleting ? "Deleting…" : "Delete"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </TableCell>
    </TableRow>
  );
}

function ExpiryCell({ doc }: { doc: VaultDocument }) {
  if (!doc.expiresOn) return <span className="text-muted-foreground">-</span>;
  if (doc.expiry === "expired") {
    return (
      <Badge
        variant="secondary"
        className={cn("border-transparent", TONE_CLASS.danger)}
      >
        Expired {formatDate(doc.expiresOn)}
      </Badge>
    );
  }
  if (doc.expiry === "soon") {
    return (
      <Badge
        variant="secondary"
        className={cn("border-transparent", TONE_CLASS.warning)}
      >
        {formatDate(doc.expiresOn)}
      </Badge>
    );
  }
  return <span className="tabular-nums">{formatDate(doc.expiresOn)}</span>;
}

function EditForm({
  doc,
  allowedKinds,
}: {
  doc: VaultDocument;
  allowedKinds: DocumentKind[];
}) {
  const { close } = useToolbox();
  const update = useMutation(api.hrDocuments.update);
  const [name, setName] = useState(doc.name);
  const [kind, setKind] = useState<DocumentKind>(doc.kind);
  const [expiresOn, setExpiresOn] = useState(doc.expiresOn ?? "");
  const [note, setNote] = useState(doc.note ?? "");
  const [saving, setSaving] = useState(false);

  // A kind the viewer may not assign (an HR-only letter, say) still shows as
  // the current choice so the select is not blank.
  const options = (
    allowedKinds.includes(doc.kind) ? allowedKinds : [doc.kind, ...allowedKinds]
  ).map((k) => ({ value: k, label: KIND_LABEL[k] }));

  async function save() {
    setSaving(true);
    try {
      await update({
        documentId: doc._id,
        name,
        kind,
        expiresOn: expiresOn || null,
        note: note || null,
      });
      toast.success("Saved.");
      close();
    } catch (error) {
      toast.error(errorText(error, "Could not save."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <ToolboxBody>
        <div className="space-y-1.5">
          <Label htmlFor={`name-${doc._id}`} className="text-xs">
            Name
          </Label>
          <Input
            id={`name-${doc._id}`}
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoFocus
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`kind-${doc._id}`} className="text-xs">
            Kind
          </Label>
          <AppSelect
            id={`kind-${doc._id}`}
            value={kind}
            onChange={(next) => setKind(next as DocumentKind)}
            options={options}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`exp-${doc._id}`} className="text-xs">
            Expires on
          </Label>
          <Input
            id={`exp-${doc._id}`}
            type="date"
            value={expiresOn}
            onChange={(e) => setExpiresOn(e.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`note-${doc._id}`} className="text-xs">
            Note
          </Label>
          <Textarea
            id={`note-${doc._id}`}
            rows={2}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Passport number, issuing office"
          />
        </div>
      </ToolboxBody>
      <ToolboxFooter>
        <Button variant="ghost" size="sm" onClick={close}>
          Cancel
        </Button>
        <Button size="sm" onClick={save} disabled={saving || !name.trim()}>
          <Pencil aria-hidden />
          {saving ? "Saving…" : "Save"}
        </Button>
      </ToolboxFooter>
    </>
  );
}
