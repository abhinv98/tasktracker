"use client";

import { useState, useEffect, useRef, useMemo } from "react";
import { useQuery, useMutation } from "convex/react";
import { useSearchParams } from "next/navigation";
import { api } from "@/convex/_generated/api";
import { Id } from "@/convex/_generated/dataModel";
import { Button, Skeleton, useToast } from "@/components/ui";
import { useOpenParam } from "@/lib/useOpenParam";
import {
  MessageSquare,
  Search,
  Send,
  Check,
  CheckCheck,
  ArrowLeft,
} from "lucide-react";

function formatTime(ts: number) {
  const d = new Date(ts);
  return d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
}

function formatDateSeparator(ts: number) {
  const d = new Date(ts);
  const now = new Date();
  const isToday = d.toDateString() === now.toDateString();
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  const isYesterday = d.toDateString() === yesterday.toDateString();
  if (isToday) return "Today";
  if (isYesterday) return "Yesterday";
  return d.toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric" });
}

type ContactRow = {
  _id: string;
  name: string;
  email: string | null;
  role: string;
  avatarUrl: string | null;
  lastMessage: string | null;
  lastMessageTime: number | null;
  unreadCount: number;
};

/** True when the search string matches the signed-in profile (name, email, designation tokens). */
function profileMatchesSearch(
  qRaw: string,
  me: {
    name?: string | null;
    email?: string | null;
    designation?: string | null;
  }
): boolean {
  const q = qRaw.toLowerCase().trim();
  if (!q) return true;
  const n = (me.name ?? "").toLowerCase();
  const em = (me.email ?? "").toLowerCase();
  const emLocal = em.split("@")[0] ?? "";
  const des = (me.designation ?? "").toLowerCase();
  if (n.includes(q) || em.includes(q) || emLocal.includes(q) || des.includes(q)) return true;
  for (const part of [...n.split(/\s+/), ...des.split(/\s+/)]) {
    if (part && (part.includes(q) || q.includes(part))) return true;
  }
  return false;
}

/** Same display + search data as the rest of the app (getCurrentUser), not only server getContacts */
function mergeContactsWithSelf(
  raw: ContactRow[] | undefined,
  me: {
    _id: string;
    name?: string | null;
    email?: string | null;
    designation?: string | null;
    role?: string | null;
    avatarUrl?: string | null;
    image?: string | null;
  }
): ContactRow[] {
  const label =
    me.name?.trim() ||
    me.designation?.trim() ||
    me.email?.split("@")[0] ||
    "You";
  const displayName = `${label} (You)`;
  const list = raw ?? [];
  const selfRow: ContactRow = {
    _id: me._id,
    name: displayName,
    email: me.email ?? null,
    role: me.role ?? "employee",
    avatarUrl: me.avatarUrl ?? me.image ?? null,
    lastMessage: null,
    lastMessageTime: null,
    unreadCount: 0,
  };

  const idx = list.findIndex((c) => String(c._id) === String(me._id));
  if (idx === -1) {
    return [selfRow, ...list];
  }
  const existing = list[idx];
  const merged: ContactRow = {
    ...existing,
    name: displayName,
    email: me.email ?? existing.email ?? null,
    avatarUrl: me.avatarUrl ?? me.image ?? existing.avatarUrl ?? null,
  };
  return [...list.slice(0, idx), merged, ...list.slice(idx + 1)];
}

function contactMatchesQuery(
  c: ContactRow,
  qRaw: string,
  me: {
    _id: string;
    name?: string | null;
    email?: string | null;
    designation?: string | null;
  }
): boolean {
  const q = qRaw.toLowerCase().trim();
  if (!q) return true;
  const email = (c.email ?? "").toLowerCase();
  const local = email.split("@")[0] ?? "";
  const base = `${c.name} ${c.role} ${email} ${local}`.toLowerCase();
  if (base.includes(q)) return true;
  const looksLikeSelfRow = /\(\s*you\s*\)\s*$/i.test(c.name.trim());
  if (String(c._id) === String(me._id) || looksLikeSelfRow) {
    return profileMatchesSearch(qRaw, me);
  }
  return false;
}

export default function MessagesPage() {
  const user = useQuery(api.users.getCurrentUser);
  const contacts = useQuery(api.dm.getContacts);
  const { toast } = useToast();
  const searchParams = useSearchParams();

  const [selectedContactId, setSelectedContactId] = useState<Id<"users"> | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [messageText, setMessageText] = useState("");
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  // URL param support: /messages?to=userId&msg=prefilledText
  useEffect(() => {
    const toParam = searchParams.get("to");
    const msgParam = searchParams.get("msg");
    if (toParam) {
      setSelectedContactId(toParam as Id<"users">);
    }
    if (msgParam) {
      setMessageText(msgParam);
    }
  }, [searchParams]);

  // ?to= can carry a garbled id: a person is asked about only once they are one of the contacts (or yourself).
  const knownContact =
    !!selectedContactId && (selectedContactId === user?._id || !!contacts?.some((c) => c._id === selectedContactId));
  const conversation = useQuery(
    api.dm.getConversation,
    knownContact && selectedContactId ? { otherUserId: selectedContactId } : "skip"
  );

  const sendMessage = useMutation(api.dm.sendMessage);
  const markRead = useMutation(api.dm.markConversationRead);

  // Auto-mark read when opening a conversation
  useEffect(() => {
    if (selectedContactId && knownContact) {
      markRead({ otherUserId: selectedContactId });
    }
  }, [selectedContactId, knownContact, markRead, conversation]);

  // ?to=<person>&open=<message id>: that message, scrolled to and marked, instead of the newest.
  const landedAt = useRef(0);
  useOpenParam(conversation !== undefined, () => {
    landedAt.current = Date.now();
  });

  // Auto-scroll to bottom, except just after landing on one message.
  useEffect(() => {
    if (Date.now() - landedAt.current < 4000) return;
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [conversation]);

  /** Always include yourself using getCurrentUser (fixes DB name mismatch + search "abhinav") */
  const contactsWithSelf = useMemo(
    () => (user ? mergeContactsWithSelf(contacts as ContactRow[] | undefined, user) : []),
    [contacts, user]
  );

  const filteredContacts = useMemo(() => {
    if (!user) return [];
    if (!searchQuery.trim()) return contactsWithSelf;
    const filtered = contactsWithSelf.filter((c) =>
      contactMatchesQuery(c, searchQuery, user)
    );
    const selfRow = contactsWithSelf.find(
      (c) => String(c._id) === String(user._id)
    );
    if (
      selfRow &&
      profileMatchesSearch(searchQuery, user) &&
      !filtered.some((c) => String(c._id) === String(user._id))
    ) {
      return [selfRow, ...filtered];
    }
    return filtered;
  }, [contactsWithSelf, searchQuery, user]);

  const selectedContact = useMemo(() => {
    if (!selectedContactId || !user) return null;
    return (
      contactsWithSelf.find((c) => String(c._id) === String(selectedContactId)) ?? null
    );
  }, [contactsWithSelf, selectedContactId, user]);

  // Guards a second Enter that lands before the first send has cleared the box.
  const sendingRef = useRef(false);
  async function handleSend() {
    if (!messageText.trim() || !selectedContactId || sendingRef.current) return;
    sendingRef.current = true;
    try {
      await sendMessage({ recipientId: selectedContactId, content: messageText });
      setMessageText("");
      await markRead({ otherUserId: selectedContactId });
      inputRef.current?.focus();
    } catch (err) {
      toast("error", err instanceof Error ? err.message : "Failed to send");
    } finally {
      sendingRef.current = false;
    }
  }

  // Group messages by date
  const groupedMessages = useMemo(() => {
    if (!conversation) return [];
    const groups: Array<{ date: string; messages: typeof conversation }> = [];
    let currentDate = "";
    for (const msg of conversation) {
      const msgDate = new Date(msg.createdAt).toDateString();
      if (msgDate !== currentDate) {
        currentDate = msgDate;
        groups.push({ date: formatDateSeparator(msg.createdAt), messages: [] });
      }
      groups[groups.length - 1].messages.push(msg);
    }
    return groups;
  }, [conversation]);

  if (!user) return null;

  return (
    <div className="flex h-[calc(100vh-3.5rem)] md:h-full bg-[var(--bg-primary)]">
      {/* LEFT PANEL — Contact List */}
      {/* Phones show one pane at a time: the contacts, or the open chat. */}
      <div className={`${selectedContactId ? "hidden md:flex" : "flex"} w-full md:w-80 shrink-0 flex-col border-r border-[var(--border)] bg-white`}>
        {/* Header */}
        <div className="px-4 py-3 border-b border-[var(--border-subtle)]">
          <h1 className="font-semibold text-[15px] text-[var(--text-primary)] mb-3">Messages</h1>
          <div className="relative">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[var(--text-muted)]" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search by name or email…"
              className="w-full pl-8 pr-3 py-2 rounded-md border border-[var(--border)] bg-[var(--bg-input)] text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-disabled)] focus:outline-none focus:ring-1 focus:ring-[var(--accent-admin)]"
            />
          </div>
        </div>

        {/* Contact List */}
        <div className="flex-1 overflow-y-auto">
          {filteredContacts.length === 0 ? (
            <p className="px-4 py-8 text-[12px] text-[var(--text-muted)] text-center">No contacts found</p>
          ) : (
            filteredContacts.map((contact) => {
              const isActive = String(selectedContactId) === String(contact._id);
              const hasUnread = contact.unreadCount > 0;
              return (
                <button
                  key={contact._id}
                  onClick={() => setSelectedContactId(contact._id as Id<"users">)}
                  className={`w-full text-left px-4 py-3 flex items-center gap-3 transition-colors border-b border-[var(--border-subtle)] ${
                    isActive ? "bg-[var(--bg-hover)]" : "hover:bg-[var(--bg-primary)]"
                  }`}
                >
                  {/* Avatar */}
                  {contact.avatarUrl ? (
                    <img src={contact.avatarUrl} alt="" className="w-9 h-9 rounded-full object-cover shrink-0" />
                  ) : (
                    <div className="w-9 h-9 rounded-full flex items-center justify-center text-[12px] font-semibold shrink-0 bg-[var(--bg-hover)] text-[var(--text-secondary)] border border-[var(--border-subtle)]">
                      {contact.name.charAt(0).toUpperCase()}
                    </div>
                  )}

                  {/* Info */}
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-1">
                      <span className={`text-[14px] truncate text-[var(--text-primary)] ${hasUnread ? "font-semibold" : "font-medium"}`}>
                        {contact.name}
                      </span>
                      {contact.lastMessageTime && (
                        <span className="text-[12px] text-[var(--text-muted)] shrink-0 tabular-nums">
                          {formatTime(contact.lastMessageTime)}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center justify-between gap-1 mt-0.5">
                      <span className={`text-[12px] truncate ${hasUnread ? "text-[var(--text-primary)] font-medium" : "text-[var(--text-muted)]"}`}>
                        {contact.lastMessage
                          ? contact.lastMessage.length > 40
                            ? contact.lastMessage.slice(0, 40) + "..."
                            : contact.lastMessage
                          : `${contact.role}`}
                      </span>
                      {hasUnread && (
                        <span className="min-w-[18px] h-[18px] flex items-center justify-center rounded-full bg-[var(--accent-admin-strong)] text-white text-[11px] font-semibold tabular-nums px-1 shrink-0">
                          {contact.unreadCount}
                        </span>
                      )}
                    </div>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* RIGHT PANEL — Conversation */}
      <div className={`${selectedContactId ? "flex" : "hidden md:flex"} flex-1 flex-col min-w-0`}>
        {selectedContact ? (
          <>
            {/* Chat Header */}
            <div className="px-4 py-3 border-b border-[var(--border)] bg-white flex items-center gap-3">
              <button
                type="button"
                onClick={() => setSelectedContactId(null)}
                className="md:hidden -ml-1 inline-flex items-center justify-center h-control w-control rounded-control text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
                aria-label="Back to list"
              >
                <ArrowLeft className="h-4 w-4" />
              </button>
              {selectedContact.avatarUrl ? (
                <img src={selectedContact.avatarUrl} alt="" className="w-8 h-8 rounded-full object-cover" />
              ) : (
                <div className="w-8 h-8 rounded-full bg-[var(--bg-hover)] flex items-center justify-center text-[12px] font-semibold text-[var(--text-secondary)]">
                  {selectedContact.name.charAt(0).toUpperCase()}
                </div>
              )}
              <div>
                <p className="text-[15px] font-semibold leading-snug text-[var(--text-primary)]">{selectedContact.name}</p>
                <p className="text-[12px] text-[var(--text-muted)] capitalize">
                  {String(selectedContactId) === String(user._id)
                    ? "Messages to yourself"
                    : selectedContact.role}
                </p>
              </div>
            </div>

            {/* Messages */}
            <div className="flex-1 overflow-y-auto px-4 py-4">
              {conversation === undefined ? (
                // Shaped like the conversation that is coming.
                <div aria-hidden className="flex flex-col gap-3 pt-6">
                  {[["start", 45], ["end", 30], ["start", 60], ["end", 40]].map(([side, w], i) => (
                    <div key={i} className={`flex ${side === "end" ? "justify-end" : "justify-start"}`}>
                      <Skeleton className="h-9 rounded-2xl" style={{ width: `${w}%` }} />
                    </div>
                  ))}
                </div>
              ) : groupedMessages.length === 0 ? (
                <div className="flex flex-col items-center justify-center h-full text-center">
                  <MessageSquare className="h-8 w-8 text-[var(--text-muted)] mb-3" aria-hidden />
                  <p className="text-[14px] font-medium text-[var(--text-primary)]">No messages yet</p>
                  <p className="text-[12px] text-[var(--text-muted)] mt-1">Send a message to start the conversation</p>
                </div>
              ) : (
                groupedMessages.map((group, gi) => (
                  <div key={gi}>
                    {/* Date separator */}
                    <div className="flex items-center gap-3 my-4">
                      <div className="flex-1 border-t border-[var(--border-subtle)]" />
                      <span className="text-[11px] font-medium text-[var(--text-muted)] bg-[var(--bg-primary)] px-2">{group.date}</span>
                      <div className="flex-1 border-t border-[var(--border-subtle)]" />
                    </div>

                    {group.messages.map((msg) => (
                      <div
                        key={msg._id}
                        data-open-id={msg._id}
                        className={`flex mb-2 ${msg.isMine ? "justify-end" : "justify-start"}`}
                      >
                        <div className={`max-w-[70%] ${msg.isMine ? "order-1" : ""}`}>
                          <div
                            className={`px-3 py-2 rounded-2xl text-[13px] leading-relaxed ${
                              msg.isMine
                                ? "bg-[var(--accent-admin-strong)] text-white rounded-br-md"
                                : "bg-[var(--bg-hover)] text-[var(--text-primary)] rounded-bl-md"
                            }`}
                          >
                            {msg.content}
                          </div>
                          <div className={`flex items-center gap-1 mt-0.5 ${msg.isMine ? "justify-end" : "justify-start"}`}>
                            <span className="text-[11px] text-[var(--text-muted)] tabular-nums">{formatTime(msg.createdAt)}</span>
                            {msg.isMine && (
                              msg.readAt ? (
                                <CheckCheck className="h-3 w-3 text-[var(--accent-employee-text)]" />
                              ) : (
                                <Check className="h-3 w-3 text-[var(--text-muted)]" />
                              )
                            )}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                ))
              )}
              <div ref={messagesEndRef} />
            </div>

            {/* Input */}
            <div className="px-4 py-3 border-t border-[var(--border)] bg-white">
              <div className="flex items-end gap-2">
                <textarea
                  ref={inputRef}
                  value={messageText}
                  onChange={(e) => setMessageText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      handleSend();
                    }
                  }}
                  placeholder={
                    String(selectedContactId) === String(user._id)
                      ? "Write a note to yourself…"
                      : `Message ${selectedContact.name}...`
                  }
                  className="flex-1 px-3 py-2 rounded-md border border-[var(--border)] bg-[var(--bg-input)] text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-disabled)] focus:outline-none focus:ring-1 focus:ring-[var(--accent-admin)] resize-none"
                  rows={1}
                  style={{ maxHeight: 120 }}
                />
                <Button
                  onClick={handleSend}
                  disabled={!messageText.trim()}
                  aria-label="Send message"
                  className="w-control h-control !px-0 shrink-0"
                >
                  <Send className="h-4 w-4" />
                </Button>
              </div>
            </div>
          </>
        ) : selectedContactId && contacts !== undefined ? (
          /* ?to= named someone who is not on the list: everyone on staff is, so this person cannot be messaged */
          <div className="flex-1 flex flex-col items-center justify-center text-center px-8">
            <MessageSquare className="h-8 w-8 text-[var(--text-muted)] mb-3" aria-hidden />
            <h2 className="text-[14px] font-medium text-[var(--text-primary)] mb-1">This person cannot be messaged here</h2>
            <p className="text-[12px] text-[var(--text-muted)] max-w-[300px]">
              Only people on the team can be messaged. Pick someone from the list.
            </p>
            <Button variant="secondary" className="mt-3 md:hidden" onClick={() => setSelectedContactId(null)}>
              Back to the list
            </Button>
          </div>
        ) : (
          /* No conversation selected */
          <div className="flex-1 flex flex-col items-center justify-center text-center px-8">
            <MessageSquare className="h-8 w-8 text-[var(--text-muted)] mb-3" aria-hidden />
            <h2 className="text-[14px] font-medium text-[var(--text-primary)] mb-1">Your Messages</h2>
            <p className="text-[12px] text-[var(--text-muted)] max-w-[300px]">
              Select someone from the list, or search your own name to message yourself. Direct messages are private.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
