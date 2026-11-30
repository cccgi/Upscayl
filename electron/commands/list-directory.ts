import { app } from "electron";
import fs from "fs";
import os from "os";
import path from "path";
import { savedBatchUpscaylFolderPath } from "../utils/config-variables";

const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".jfif", ".webp", ".bmp"]);

export interface DirectoryListing {
  path: string;
  parent: string | null;
  dirs: { name: string; path: string }[];
  images: { name: string; path: string }[];
  drives: string[];
  /** Explorer-style Quick access entries (Desktop, Downloads, ...) that exist on this machine */
  places: { id: string; name: string; path: string }[];
  error?: string;
}

const PLACES = [
  { id: "desktop", name: "Desktop" },
  { id: "downloads", name: "Downloads" },
  { id: "documents", name: "Documents" },
  { id: "pictures", name: "Pictures" },
  { id: "videos", name: "Videos" },
  { id: "music", name: "Music" },
] as const;

const listPlaces = () => {
  const places: DirectoryListing["places"] = [];
  for (const p of PLACES) {
    try {
      const dir = app.getPath(p.id);
      if (dir && fs.existsSync(dir)) places.push({ ...p, path: dir });
    } catch (_) {}
  }
  return places;
};

const listDrives = (): string[] => {
  if (process.platform !== "win32") return [];
  const drives: string[] = [];
  for (let c = 65; c <= 90; c++) {
    const root = `${String.fromCharCode(c)}:\\`;
    if (fs.existsSync(root)) drives.push(root);
  }
  return drives;
};

/** Lists sub-folders and images of a folder for the in-app batch folder browser. */
const listDirectory = async (
  _event,
  requested?: string,
): Promise<DirectoryListing> => {
  const start =
    requested ||
    savedBatchUpscaylFolderPath ||
    os.homedir() ||
    path.parse(process.cwd()).root;
  const dir = path.resolve(start);
  const parentDir = path.dirname(dir);
  const result: DirectoryListing = {
    path: dir,
    parent: parentDir !== dir ? parentDir : null,
    dirs: [],
    images: [],
    drives: listDrives(),
    places: listPlaces(),
  };

  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        result.dirs.push({ name: entry.name, path: full });
      } else if (IMAGE_EXTS.has(path.extname(entry.name).toLowerCase())) {
        result.images.push({ name: entry.name, path: full });
      }
    }
    const byName = (a: { name: string }, b: { name: string }) =>
      a.name.localeCompare(b.name, undefined, { numeric: true });
    result.dirs.sort(byName);
    result.images.sort(byName);
  } catch (err) {
    result.error = err instanceof Error ? err.message : String(err);
  }
  return result;
};

export default listDirectory;
