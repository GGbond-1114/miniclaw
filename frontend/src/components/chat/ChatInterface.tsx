"use client";
import { useState, useEffect, useRef } from "react";
import ReactMarkdown from "react-markdown";
import { fetchSessionMessages, SessionMessage } from "@/lib/api";

interface ChatInterfaceProps {
  sessionId: string;
  onSessionActivity?: () => void;
}

export function ChatInterface({ sessionId, onSessionActivity }: ChatInterfaceProps) {
  const [messages, setMessages] = useState<SessionMessage[]>([]);
  const [input, setInput] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  };

  useEffect(() => {
    scrollToBottom();
  }, [messages]);

  useEffect(() => {
    setMessages([]);
    fetchSessionMessages(sessionId)
      .then((data) => {
        if (Array.isArray(data.messages)) {
          setMessages(
            data.messages.map((message: SessionMessage) => ({
              role: message.role,
              content: message.content,
              tool_calls: message.tool_calls,
            }))
          );
        }
      })
      .catch(console.error);
  }, [sessionId]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim() || isLoading) return;

    const userMsg: SessionMessage = { role: "user", content: input };
    setMessages(prev => [...prev, userMsg]);
    setInput("");
    setIsLoading(true);

    try {
      const response = await fetch("http://localhost:8002/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: userMsg.content, session_id: sessionId, stream: true }),
      });

      if (!response.body) throw new Error("No response body");

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n\n");
        buffer = lines.pop() || ""; // Keep the last incomplete chunk

        for (const line of lines) {
            if (line.startsWith("data: ")) {
                const dataStr = line.replace("data: ", "").trim();
                if (dataStr === "[DONE]") break;
                try {
                    const data = JSON.parse(dataStr);
                    if (data.type === "message") {
                        setMessages(prev => [...prev, {
                            role: data.role,
                            content: data.content,
                            tool_calls: data.tool_calls
                        }]);
                    }
                } catch (e) {
                    console.error("Error parsing SSE", e);
                }
            }
        }
      }

    } catch (err) {
      console.error(err);
    } finally {
      setIsLoading(false);
      onSessionActivity?.();
    }
  };

  return (
    <div className="flex h-full w-full flex-1 flex-col bg-background">
      <div className="border-b px-4 py-3">
        <div className="text-xs uppercase tracking-[0.2em] text-muted-foreground">Active Session</div>
        <div className="mt-1 font-mono text-sm text-foreground">{sessionId}</div>
      </div>
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {messages.map((msg, idx) => (
          <div key={idx} className={`flex ${msg.role === "user" ? "justify-end" : "justify-start"}`}>
            <div className={`max-w-[80%] rounded-lg p-3 ${
              msg.role === "user" ? "bg-primary text-primary-foreground" : "bg-muted"
            }`}>
              <div className="font-bold text-xs mb-1 uppercase opacity-70">{msg.role}</div>
              <div className="prose dark:prose-invert text-sm break-words">
                <ReactMarkdown>{msg.content || ""}</ReactMarkdown>
              </div>
              {msg.tool_calls && msg.tool_calls.length > 0 && (
                  <div className="mt-2 text-xs font-mono bg-black/10 p-2 rounded overflow-x-auto">
                      {msg.tool_calls.map((tc: any, i: number) => (
                          <div key={i}>
                              <span className="font-bold">{tc.name}</span>: {JSON.stringify(tc.args)}
                          </div>
                      ))}
                  </div>
              )}
            </div>
          </div>
        ))}
        <div ref={messagesEndRef} />
      </div>
      <form onSubmit={handleSubmit} className="p-4 border-t bg-background">
        <div className="flex gap-2">
            <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Type a message..."
            className="flex-1 p-2 border rounded-md bg-input text-foreground"
            disabled={isLoading}
            />
            <button 
                type="submit" 
                disabled={isLoading}
                className="bg-primary text-primary-foreground px-4 py-2 rounded-md disabled:opacity-50"
            >
                Send
            </button>
        </div>
      </form>
    </div>
  );
}
