"use client";

import { useMutation, useQuery } from "convex/react";
import { useEffect, useRef, useState } from "react";
import { api } from "@/convex/_generated/api";
import { MessageCircle, Send } from "lucide-react";
import { EmptyState, PortalCard } from "@/components/portal/shared";
import { PortalButton, PortalPageHeader, PortalSkeleton } from "@/components/portal/ui";
import { pageClass } from "@/components/ui/classes";
import { useToast } from "@/components/ui/Toast";

type Message = {
  _id: string;
  senderType: "client" | "manager";
  senderName?: string;
  content: string;
  createdAt: number;
};

function dayLabel(ts: number): string {
  const d = new Date(ts);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const yesterday = new Date(today.getTime() - 86400000);
  const day = new Date(d);
  day.setHours(0, 0, 0, 0);
  if (day.getTime() === today.getTime()) return "Today";
  if (day.getTime() === yesterday.getTime()) return "Yesterday";
  return d.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });
}

function timeLabel(ts: number): string {
  return new Date(ts).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
}

/** Slack-style grouping: day dividers, and consecutive messages from the
 *  same sender within 5 minutes collapse under one name/avatar. */
function groupMessages(messages: Message[]) {
  const days: { label: string; groups: { first: Message; rest: Message[] }[] }[] = [];
  for (const msg of messages) {
    const label = dayLabel(msg.createdAt);
    let day = days[days.length - 1];
    if (!day || day.label !== label) {
      day = { label, groups: [] };
      days.push(day);
    }
    const lastGroup = day.groups[day.groups.length - 1];
    const lastMsg = lastGroup ? (lastGroup.rest[lastGroup.rest.length - 1] ?? lastGroup.first) : null;
    if (
      lastGroup &&
      lastMsg &&
      lastGroup.first.senderType === msg.senderType &&
      (lastGroup.first.senderName ?? "") === (msg.senderName ?? "") &&
      msg.createdAt - lastMsg.createdAt < 5 * 60 * 1000
    ) {
      lastGroup.rest.push(msg);
    } else {
      day.groups.push({ first: msg, rest: [] });
    }
  }
  return days;
}

export default function PortalMessagesPage() {
  const session = useQuery(api.clientPortal.getPortalSession);
  const messages = useQuery(api.clientPortal.getPortalMessages);
  const sendMessage = useMutation(api.clientPortal.sendPortalMessage);

  const [content, setContent] = useState("");
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const { toast } = useToast();
  const bottomRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages?.length]);

  if (!session || messages === undefined) {
    return (
      <div className={`${pageClass} space-y-4`}>
        <div className="p-shimmer h-6 w-40" />
        <PortalSkeleton rows={4} />
      </div>
    );
  }

  const days = groupMessages(messages as Message[]);

  async function handleSend() {
    // The ref, not the state, stops a second Enter sending the message twice.
    if (!content.trim() || sendingRef.current) return;
    sendingRef.current = true;
    setSending(true);
    try {
      await sendMessage({ content: content.trim() });
      setContent("");
      if (textareaRef.current) textareaRef.current.style.height = "auto";
    } catch {
      toast("error", "Your message was not sent. Please try again.");
    }
    sendingRef.current = false;
    setSending(false);
  }

  return (
    // Fills the visible panel: phones lose the 56px top bar; md+ loses the frame's 16px margin and 2px border.
    <div className={`${pageClass} flex flex-col gap-4 h-[calc(100dvh-56px)] md:h-[calc(100dvh-18px)]`}>
      <div className="shrink-0">
        <PortalPageHeader
          title="Messages"
          description="A direct line to your Ecultify team. They see your messages right away."
        />
      </div>

      <PortalCard className="flex-1 flex flex-col min-h-0">
        <div className="flex-1 overflow-y-auto px-4 py-3">
          {days.length === 0 && (
            <EmptyState
              icon={<MessageCircle />}
              title="No messages yet."
              hint="Say hello to the team to get started."
            />
          )}
          {days.map((day) => (
            <div key={day.label}>
              {/* Day divider */}
              <div className="flex items-center gap-3 my-4">
                <div className="flex-1 h-px bg-[var(--p-border-subtle)]" />
                <span className="text-[12px] font-medium text-[var(--p-text-3)]">{day.label}</span>
                <div className="flex-1 h-px bg-[var(--p-border-subtle)]" />
              </div>
              {/* Message groups: yours in ink on the right, the team's in grey on the left */}
              {day.groups.map((group) => {
                const isClient = group.first.senderType === "client";
                const name = group.first.senderName || (isClient ? "You" : "Ecultify Team");
                return (
                  <div
                    key={group.first._id}
                    className={`flex flex-col mb-3 ${isClient ? "items-end" : "items-start"}`}
                  >
                    <div className="flex items-baseline gap-2 mb-1">
                      <span className="text-[12px] font-medium text-[var(--p-text-2)]">{name}</span>
                      <span className="text-[12px] text-[var(--p-text-3)] tabular-nums">
                        {timeLabel(group.first.createdAt)}
                      </span>
                    </div>
                    <div className={`flex flex-col gap-1 max-w-[85%] sm:max-w-[70%] ${isClient ? "items-end" : "items-start"}`}>
                      {[group.first, ...group.rest].map((m) => (
                        <p
                          key={m._id}
                          className={`px-3 py-2 rounded-2xl text-[13px] leading-relaxed break-words whitespace-pre-wrap ${
                            isClient
                              ? "bg-[var(--p-ink)] text-white rounded-br-md"
                              : "bg-[var(--p-hover)] text-[var(--p-text)] rounded-bl-md"
                          }`}
                        >
                          {m.content}
                        </p>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          ))}
          <div ref={bottomRef} />
        </div>

        {/* Composer */}
        <div className="border-t border-[var(--p-border-subtle)] px-4 py-3">
          <div className="flex items-end gap-2">
            <textarea
              ref={textareaRef}
              value={content}
              onChange={(e) => {
                setContent(e.target.value);
                e.target.style.height = "auto";
                e.target.style.height = Math.min(e.target.scrollHeight + 2, 120) /* + the 1px border top and bottom */ + "px";
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void handleSend();
                }
              }}
              rows={1}
              aria-label={`Message the ${session.brand.name} team`}
              placeholder={`Message the ${session.brand.name} team`}
              className="p-input flex-1 resize-none max-h-[120px]"
            />
            <PortalButton
              onClick={() => void handleSend()}
              disabled={sending || !content.trim()}
              className="shrink-0 w-[44px] sm:w-control !px-0"
              title="Send (Enter)"
              aria-label="Send message"
            >
              <Send className="h-4 w-4" />
            </PortalButton>
          </div>
          <p className="text-[12px] text-[var(--p-text-3)] mt-1.5">
            Enter to send, Shift+Enter for a new line
          </p>
        </div>
      </PortalCard>
    </div>
  );
}
