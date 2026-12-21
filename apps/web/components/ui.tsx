import type { ButtonHTMLAttributes, InputHTMLAttributes, SelectHTMLAttributes } from "react";

type Variant = "primary" | "secondary" | "danger";

const VARIANTS: Record<Variant, string> = {
  primary: "bg-green-600 text-white hover:bg-green-500",
  secondary: "border border-neutral-700 bg-neutral-900 hover:bg-neutral-800",
  danger: "bg-red-700 text-white hover:bg-red-600",
};

export function Button({ variant = "secondary", className = "", ...props }:
  ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return (
    <button
      className={`rounded-md px-3 py-1.5 text-sm font-medium transition-colors disabled:opacity-50 ${VARIANTS[variant]} ${className}`}
      {...props}
    />
  );
}

const FIELD = "rounded-md border border-neutral-700 bg-neutral-900 px-3 py-1.5 text-sm outline-none focus:border-green-600";

export function Input({ className = "", ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={`${FIELD} ${className}`} {...props} />;
}

export function Select({ className = "", ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select className={`${FIELD} ${className}`} {...props} />;
}

export function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1 text-sm">
      <span className="text-neutral-400">{label}</span>
      {children}
    </label>
  );
}

export function Card({ title, children, className = "" }: { title?: string; children: React.ReactNode; className?: string }) {
  return (
    <section className={`rounded-lg border border-neutral-800 p-4 ${className}`}>
      {title && <h2 className="mb-3 font-medium">{title}</h2>}
      {children}
    </section>
  );
}

export function ErrorText({ children }: { children: React.ReactNode }) {
  return children ? <p className="text-sm text-red-400">{children}</p> : null;
}

export function StatusDot({ status }: { status: "unknown" | "online" | "offline" }) {
  const color = status === "online" ? "bg-green-500" : status === "offline" ? "bg-red-500" : "bg-neutral-500";
  return <span className={`inline-block h-2 w-2 rounded-full ${color}`} aria-label={status} title={status} />;
}
