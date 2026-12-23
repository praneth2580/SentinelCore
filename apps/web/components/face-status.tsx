import { FACE_REASONS } from "@/lib/faces";
import type { FaceSheet } from "@/lib/types";
import { Badge } from "./ui";

export function FaceStatus({ sheet }: { sheet: Pick<FaceSheet, "status" | "combined_count" | "reason"> }) {
  if (sheet.status === "queued" || sheet.status === "running") return <Badge tone="sodium">Building</Badge>;
  if (sheet.status === "done") return <Badge tone="signal">{sheet.combined_count ? "Ready" : "Frames only"}</Badge>;
  return <Badge tone="tally">{FACE_REASONS[sheet.reason ?? "error"]?.title ?? "Didn't work"}</Badge>;
}
