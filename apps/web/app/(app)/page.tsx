import { CameraGrid } from "@/components/camera-grid";
import { EventFeed } from "@/components/event-feed";

export default function LivePage() {
  return (
    <main className="flex flex-col gap-4 lg:flex-row">
      <section className="flex-1">
        <CameraGrid />
      </section>
      <aside className="w-full lg:w-80">
        <EventFeed />
      </aside>
    </main>
  );
}
