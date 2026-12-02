"use client";

import { useMutation, useQuery } from "convex/react";
import { Bell, Loader2, Pin, PinOff, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { AppSelect } from "@/components/hrms/app-select";
import { EmptyState, PageHeader } from "@/components/hrms/page-header";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/hrms/ui/avatar";
import { Button } from "@/components/hrms/ui/button";
import { Card, CardContent } from "@/components/hrms/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/hrms/ui/dialog";
import { Input } from "@/components/hrms/ui/input";
import { Label } from "@/components/hrms/ui/label";
import { Skeleton } from "@/components/hrms/ui/skeleton";
import { Switch } from "@/components/hrms/ui/switch";
import { Textarea } from "@/components/hrms/ui/textarea";
import { formatRelative, initials } from "@/lib/hrms/format";
import { api } from "@/convex/_generated/api";
import { atLeast } from "@/convex/lib/hrmsRole";
import { Id } from "@/convex/_generated/dataModel";
import { errorText } from "@/lib/hrms/utils";

export default function AnnouncementsPage() {
  const announcements = useQuery(api.hrAnnouncements.list, {});
  const viewer = useQuery(api.hrms.me);
  const chart = useQuery(api.hrOrg.chart);
  const togglePin = useMutation(api.hrAnnouncements.togglePin);
  const remove = useMutation(api.hrAnnouncements.remove);

  const isHr = !!viewer && atLeast(viewer.role, "hr");
  // HR posts to everyone or any department. A reporting manager posts to
  // their own department only, so one with no department cannot post.
  const ownDepartment = chart?.viewer.departmentId ?? null;
  const canPost = isHr || (viewer?.role === "manager" && !!ownDepartment);

  return (
    <div data-hrms="" className="p-4 sm:p-6 lg:p-8">
      <PageHeader
        description="News for the whole company and for your department."
        actions={
          canPost ? (
            <ComposeDialog only={isHr ? null : ownDepartment} />
          ) : null
        }
      />

      {announcements === undefined ? (
        <Skeleton className="h-64 w-full" />
      ) : announcements.length === 0 ? (
        <EmptyState
          icon={<Bell className="size-5" />}
          title="Nothing posted yet"
          description="Announcements from HR and reporting managers show here."
        />
      ) : (
        <div className="space-y-4">
          {announcements.map((item) => (
            <Card key={item._id}>
              <CardContent className="py-1">
                <div className="flex items-start gap-4">
                  <Avatar className="size-9 shrink-0">
                    {item.authorAvatar && (
                      <AvatarImage src={item.authorAvatar} alt="" />
                    )}
                    <AvatarFallback className="text-xs">
                      {initials(item.authorName)}
                    </AvatarFallback>
                  </Avatar>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="font-medium">{item.title}</h2>
                      {item.pinned && (
                        <span className="flex items-center gap-1 rounded bg-primary-subtle px-1.5 py-0.5 text-[10px] font-medium text-primary-ink">
                          <Pin className="size-2.5" />
                          Pinned
                        </span>
                      )}
                      {item.departmentName && (
                        <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                          {item.departmentName}
                        </span>
                      )}
                    </div>
                    <p className="mt-2 text-sm whitespace-pre-wrap text-muted-foreground">
                      {item.body}
                    </p>
                    <p className="mt-3 text-xs text-muted-foreground">
                      {item.authorName}, {formatRelative(item.publishedAt)}
                    </p>
                  </div>

                  {item.canManage && (
                    <div className="flex shrink-0 gap-1">
                      {/* Pinning is HR's; the author may only delete. */}
                      {isHr && <Button
                        variant="ghost"
                        size="icon"
                        aria-label={item.pinned ? "Unpin" : "Pin to the top"}
                        onClick={async () => {
                          try {
                            await togglePin({ announcementId: item._id });
                          } catch (error) {
                            toast.error(errorText(error, "Action failed."));
                          }
                        }}
                      >
                        {item.pinned ? (
                          <PinOff className="size-4" />
                        ) : (
                          <Pin className="size-4" />
                        )}
                      </Button>}
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`Delete ${item.title}`}
                        onClick={async () => {
                          try {
                            await remove({ announcementId: item._id });
                            toast.success("Announcement deleted.");
                          } catch (error) {
                            toast.error(errorText(error, "Delete failed."));
                          }
                        }}
                      >
                        <Trash2 className="size-4" />
                      </Button>
                    </div>
                  )}
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}

/** `only`: the one department this person may post to; null for HR, who picks. */
function ComposeDialog({ only }: { only: Id<"hrDepartments"> | null }) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [pinned, setPinned] = useState(false);
  const [departmentId, setDepartmentId] = useState<string>(only ?? "");
  const [saving, setSaving] = useState(false);

  const departments = useQuery(api.hrDepartments.list);
  const create = useMutation(api.hrAnnouncements.create);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    try {
      await create({
        title: title.trim(),
        body: body.trim(),
        pinned,
        departmentId: departmentId
          ? (departmentId as Id<"hrDepartments">)
          : undefined,
      });
      toast.success("Announcement posted.");
      setOpen(false);
      setTitle("");
      setBody("");
      setPinned(false);
      setDepartmentId(only ?? "");
    } catch (error) {
      toast.error(errorText(error, "Could not post."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        render={
          <Button>
            <Plus className="size-4" />
            New announcement
          </Button>
        }
      />
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>New announcement</DialogTitle>
          <DialogDescription>
            {only
              ? "This goes to everyone in your department, in the app and in their notifications."
              : "This goes to everyone, or to one department, in the app and in their notifications."}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="atitle">Title</Label>
            <Input
              id="atitle"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              required
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="abody">Message</Label>
            <Textarea
              id="abody"
              value={body}
              onChange={(e) => setBody(e.target.value)}
              rows={6}
              required
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="aaudience">Audience</Label>
            <AppSelect
              id="aaudience"
              value={departmentId}
              onChange={setDepartmentId}
              placeholder="Everyone"
              disabled={!!only}
              options={[
                ...(only ? [] : [{ value: "", label: "Everyone" }]),
                ...(departments ?? [])
                  .filter((d) => !only || d._id === only)
                  .map((d) => ({
                    value: d._id,
                    label: d.name,
                  })),
              ]}
            />
          </div>
          {!only && <div className="flex items-center gap-3">
            <Switch
              id="apinned"
              checked={pinned}
              onCheckedChange={(checked) => setPinned(Boolean(checked))}
            />
            <Label htmlFor="apinned" className="font-normal">
              Pin to the top
            </Label>
          </div>}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setOpen(false)}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={saving}>
              {saving && <Loader2 className="size-4 animate-spin" />}
              Post
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
