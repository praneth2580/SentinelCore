// Latest still frame per camera, uploaded by the AI engine every ~30 seconds.
// Used for calibrating cameras against the map. Kept in memory only.

type Snapshot = { jpeg: Buffer; at: Date };
const snapshots = new Map<string, Snapshot>();

export function saveSnapshot(cameraId: string, jpeg: Buffer): void {
  snapshots.set(cameraId, { jpeg, at: new Date() });
}

export function getSnapshot(cameraId: string): Snapshot | undefined {
  return snapshots.get(cameraId);
}

export function deleteSnapshot(cameraId: string): void {
  snapshots.delete(cameraId);
}
