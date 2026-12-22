"use client";

import { Shell } from "@/components/shell";
import { RequireAuth } from "@/lib/auth";
import { SocketProvider } from "@/lib/socket";

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <RequireAuth>
      <SocketProvider>
        <Shell>{children}</Shell>
      </SocketProvider>
    </RequireAuth>
  );
}
