"use client";

import React, { useState } from "react";
import { Bot, Send, ShieldCheck } from "lucide-react";
import { useApp } from "@/components/AppProviders";
import { apiFetch } from "@/lib/client/api";
import { Badge, Button, Card, inputClass } from "@/components/ui";

interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

export default function AdvisorPage() {
  const { workspace, toast } = useApp();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);

  if (!workspace || workspace.profile.role !== "owner") {
    return (
      <Card className="p-8 text-center text-sm text-[var(--text-muted)]">
        AI Advisor is available only to the account owner.
      </Card>
    );
  }

  async function handleSend(e: React.FormEvent) {
    e.preventDefault();
    const text = input.trim();
    if (!text || sending) return;
    const nextHistory: ChatMessage[] = [...messages.slice(-19), { role: "user", content: text }];
    setMessages(nextHistory);
    setInput("");
    setSending(true);
    try {
      const res = await apiFetch<{ configured: boolean; reply: string }>("/api/advisor", {
        method: "POST",
        body: JSON.stringify({ messages: nextHistory }),
      });
      setMessages((prev) => [...prev, { role: "assistant", content: res.reply }]);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Advisor request failed.", "error");
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="flex min-h-[70dvh] flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <Bot className="h-6 w-6 text-blue-600 dark:text-blue-400" />
          <h1 className="text-2xl font-bold tracking-tight">AI Advisor</h1>
        </div>
        <Badge tone="positive">
          <ShieldCheck className="h-3 w-3" />
          Aggregates only · 20/min
        </Badge>
      </div>

      <Card className="flex flex-1 flex-col p-4">
        <div className="flex-1 space-y-3 overflow-y-auto pb-4">
          {messages.length === 0 ? (
            <div className="py-10 text-center text-sm text-[var(--text-muted)]">
              <p>Ask about your collections, dues, cash position, or repayment pace.</p>
              <p className="mt-1 text-xs">Customer names, phone numbers, IDs, and village names are stripped before leaving the server.</p>
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                {["How are collections this month?", "Summarize overdue risk"].map((q) => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => setInput(q)}
                    className="rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] px-3 py-1.5 text-xs font-medium hover:border-blue-400"
                  >
                    {q}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map((m, idx) => (
              <div
                key={idx}
                className={`max-w-[88%] whitespace-pre-wrap rounded-2xl px-4 py-2.5 text-sm ${
                  m.role === "user"
                    ? "ml-auto bg-blue-600 text-white"
                    : "bg-[var(--surface-muted)] text-[var(--text)]"
                }`}
              >
                {m.content}
              </div>
            ))
          )}
        </div>

        <form onSubmit={handleSend} className="flex gap-2 border-t border-[var(--border)] pt-3">
          <input
            type="text"
            maxLength={4000}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask a question…"
            className={inputClass}
          />
          <Button type="submit" variant="cash" disabled={sending || !input.trim()}>
            <Send className="h-4 w-4" />
          </Button>
        </form>
      </Card>
    </div>
  );
}
