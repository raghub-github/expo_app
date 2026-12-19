"use client";

import { useEffect } from "react";

const SECRET =
  /((?:apikey|api_key|access_token|refresh_token|anon_key|service_role|authorization|bearer|password|secret)=)[^&\s"'<>]+/gi;
const JWT = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const PG = /postgres(?:ql)?:\/\/[^\s"'<>]+/gi;

function redact(value: unknown): unknown {
  if (typeof value === "string") {
    return value.replace(SECRET, "$1[redacted]").replace(JWT, "[redacted]").replace(PG, "[redacted]");
  }
  if (value instanceof Error) {
    const next = new Error(redact(value.message) as string);
    next.name = value.name;
    next.stack = typeof value.stack === "string" ? (redact(value.stack) as string) : value.stack;
    return next;
  }
  return value;
}

function wrap(method: "log" | "info" | "warn" | "error" | "debug") {
  const original = console[method].bind(console);
  console[method] = (...args: unknown[]) => {
    original(...args.map(redact));
  };
}

export function RedactConsoleSecrets() {
  useEffect(() => {
    if (typeof window === "undefined") return;
    if ((window as Window & { __gmConsoleRedacted?: boolean }).__gmConsoleRedacted) return;
    (window as Window & { __gmConsoleRedacted?: boolean }).__gmConsoleRedacted = true;
    wrap("log");
    wrap("info");
    wrap("warn");
    wrap("error");
    wrap("debug");
  }, []);
  return null;
}
