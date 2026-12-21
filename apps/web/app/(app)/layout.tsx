"use client";

import { Nav } from "@/components/nav";
import { RequireAuth } from "@/lib/auth";
import { SocketProvider } from "@/lib/socket";

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <RequireAuth>
      <SocketProvider>
        <Nav />
        <div className="mx-auto max-w-screen-2xl p-4">{children}</div>
      </SocketProvider>
    </RequireAuth>
  );
}
