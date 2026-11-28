"use client";

import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ELECTRON_COMMANDS } from "@common/electron-commands";
import { sanitizePath } from "@common/sanitize-path";
import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ChevronRight,
  Folder,
  HardDrive,
  Image as ImageIcon,
  LayoutGrid,
  List,
  Monitor,
  Search,
  Star,
  X,
} from "lucide-react";

interface Entry {
  name: string;
  path: string;
}

interface DirectoryListing {
  path: string;
  parent: string | null;
  dirs: Entry[];
  images: Entry[];
  drives: string[];
  places: { id: string; name: string; path: string }[];
  error?: string;
}

interface Props {
  open: boolean;
  onClose: () => void;
  /** `selectedFiles` is empty when the user wants the whole folder */
  onConfirm: (folder: string, selectedFiles: string[]) => void;
}

const LAST_DIR_KEY = "batchBrowseDir";

const readLastDir = () => {
  try {
    return localStorage.getItem(LAST_DIR_KEY) || undefined;
  } catch (_) {
    return undefined;
  }
};

const baseName = (p: string) =>
  p
    .replace(/[\\/]+$/, "")
    .split(/[\\/]/)
    .pop() || p;

/** "E:\a\b" -> [{label:"E:", path:"E:\"}, {label:"a", path:"E:\a"}, ...] */
const breadcrumbs = (full: string) => {
  const isWin = /^[A-Za-z]:/.test(full) || full.includes("\\");
  const parts = full.split(/[\\/]/).filter(Boolean);
  const crumbs: { label: string; path: string }[] = [];
  parts.forEach((part, i) => {
    const joined = parts.slice(0, i + 1).join(isWin ? "\\" : "/");
    crumbs.push({
      label: part,
      path: isWin ? (i === 0 ? joined + "\\" : joined) : "/" + joined,
    });
  });
  return crumbs;
};

/**
 * Folder browser for Batch mode, laid out like the Windows file dialog: Back / Forward / Up,
 * clickable address bar, search box, Quick access + This PC navigation pane, large-icon thumbnails
 * and a Folder field with Select Folder / Cancel.
 */
export default function FolderBrowserDialog({
  open,
  onClose,
  onConfirm,
}: Props) {
  const [listing, setListing] = useState<DirectoryListing | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState("");
  const [view, setView] = useState<"icons" | "list">("icons");
  const [editingAddress, setEditingAddress] = useState(false);
  const [addressText, setAddressText] = useState("");
  const [history, setHistory] = useState<{ stack: string[]; index: number }>({
    stack: [],
    index: -1,
  });
  const anchorRef = useRef<string | null>(null);
  const historyRef = useRef(history);
  historyRef.current = history;

  const load = useCallback(
    async (target?: string, mode: "push" | "history" = "push") => {
      setLoading(true);
      try {
        const res: DirectoryListing = await window.electron.invoke(
          ELECTRON_COMMANDS.LIST_DIRECTORY,
          target,
        );
        if (res.error) {
          setError(`Windows can't open "${res.path}": ${res.error}`);
          // Keep showing the previous folder when a typed/clicked path can't be read
          setListing((prev) => prev ?? res);
          return;
        }
        setError("");
        setListing(res);
        setSelected(new Set());
        setFilter("");
        anchorRef.current = null;
        if (mode === "push") {
          setHistory((h) => {
            const stack = [...h.stack.slice(0, h.index + 1), res.path];
            return { stack, index: stack.length - 1 };
          });
        }
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  const goBack = useCallback(() => {
    const { stack, index } = historyRef.current;
    if (index <= 0) return;
    setHistory({ stack, index: index - 1 });
    load(stack[index - 1], "history");
  }, [load]);

  const goForward = useCallback(() => {
    const { stack, index } = historyRef.current;
    if (index >= stack.length - 1) return;
    setHistory({ stack, index: index + 1 });
    load(stack[index + 1], "history");
  }, [load]);

  // Start in the last folder used each time the dialog opens
  useEffect(() => {
    if (!open) return;
    setHistory({ stack: [], index: -1 });
    setEditingAddress(false);
    load(readLastDir());
  }, [open, load]);

  const visibleDirs = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return (listing?.dirs ?? []).filter(
      (d) => !q || d.name.toLowerCase().includes(q),
    );
  }, [listing, filter]);
  const visibleImages = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return (listing?.images ?? []).filter(
      (i) => !q || i.name.toLowerCase().includes(q),
    );
  }, [listing, filter]);
  const entries = useMemo(
    () => [...visibleDirs, ...visibleImages],
    [visibleDirs, visibleImages],
  );

  const selectedDirs = visibleDirs.filter((d) => selected.has(d.path));
  const selectedImages = visibleImages.filter((i) => selected.has(i.path));

  // What "Select Folder" will use, same rules as the Windows folder picker
  const target = useMemo(() => {
    if (!listing) return null;
    if (selectedDirs.length === 1 && selectedImages.length === 0) {
      return { folder: selectedDirs[0].path, files: [] as string[] };
    }
    // Several images picked = only those; one (or none) = the whole folder
    return {
      folder: listing.path,
      files: selectedImages.length > 1 ? selectedImages.map((i) => i.name) : [],
    };
  }, [listing, selectedDirs, selectedImages]);

  const confirm = useCallback(() => {
    if (!target) return;
    try {
      localStorage.setItem(LAST_DIR_KEY, listing?.path ?? target.folder);
    } catch (_) {}
    onConfirm(target.folder, target.files);
  }, [target, listing, onConfirm]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      const inField = (e.target as HTMLElement)?.tagName === "INPUT";
      if (e.key === "Escape" && !inField) onClose();
      if (inField) return;
      if (e.altKey && e.key === "ArrowLeft") goBack();
      else if (e.altKey && e.key === "ArrowRight") goForward();
      else if (e.altKey && e.key === "ArrowUp" && listing?.parent)
        load(listing.parent);
      else if (e.key === "Backspace") goBack();
      else if (e.key === "Enter" && selectedDirs.length === 1) {
        load(selectedDirs[0].path);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
        e.preventDefault();
        setSelected(new Set(visibleImages.map((i) => i.path)));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    open,
    onClose,
    goBack,
    goForward,
    load,
    listing,
    selectedDirs,
    visibleImages,
  ]);

  if (!open) return null;

  const select = (entry: Entry, e: React.MouseEvent) => {
    if (e.shiftKey && anchorRef.current) {
      const a = entries.findIndex((x) => x.path === anchorRef.current);
      const b = entries.findIndex((x) => x.path === entry.path);
      if (a >= 0 && b >= 0) {
        const [from, to] = a < b ? [a, b] : [b, a];
        setSelected(new Set(entries.slice(from, to + 1).map((x) => x.path)));
        return;
      }
    }
    anchorRef.current = entry.path;
    if (e.ctrlKey || e.metaKey) {
      setSelected((prev) => {
        const next = new Set(prev);
        if (next.has(entry.path)) next.delete(entry.path);
        else next.add(entry.path);
        return next;
      });
    } else {
      setSelected(new Set([entry.path]));
    }
  };

  const crumbs = listing ? breadcrumbs(listing.path) : [];
  const folderFieldValue = target ? baseName(target.folder) : "";
  const folderName = listing ? baseName(listing.path) : "";

  const navItem = (
    label: string,
    path: string,
    icon: React.ReactNode,
    key: string,
  ) => {
    const active = listing?.path.toLowerCase() === path.toLowerCase();
    return (
      <button
        key={key}
        onClick={() => load(path)}
        title={path}
        className={`flex w-full items-center gap-2 truncate px-3 py-1 text-left text-[13px] ${
          active ? "bg-[#cce8ff]" : "hover:bg-[#e5f3ff]"
        }`}
      >
        {icon}
        <span className="truncate">{label}</span>
      </button>
    );
  };

  const iconBtn =
    "flex h-7 w-7 items-center justify-center rounded-sm text-[#333] hover:bg-[#e5f3ff] disabled:cursor-default disabled:text-[#bbb] disabled:hover:bg-transparent";

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/40 p-6">
      <div className="flex h-full max-h-[82vh] w-full max-w-[1000px] select-none flex-col overflow-hidden border border-[#7a7a7a] bg-white text-[#1a1a1a] shadow-2xl">
        {/* TITLE BAR */}
        <div className="flex items-center justify-between bg-white pl-3">
          <div className="flex items-center gap-2 text-xs">
            <Folder className="h-4 w-4 fill-[#f4c542] text-[#d9a21b]" />
            Select Batch Folder
          </div>
          <button
            onClick={onClose}
            className="flex h-8 w-11 items-center justify-center hover:bg-[#e81123] hover:text-white"
            title="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* NAVIGATION ROW */}
        <div className="flex items-center gap-1 border-b border-[#e0e0e0] px-2 py-1.5">
          <button
            className={iconBtn}
            onClick={goBack}
            disabled={history.index <= 0}
            title="Back (Alt+Left)"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
          <button
            className={iconBtn}
            onClick={goForward}
            disabled={history.index >= history.stack.length - 1}
            title="Forward (Alt+Right)"
          >
            <ArrowRight className="h-4 w-4" />
          </button>
          <button
            className={iconBtn}
            onClick={() => listing?.parent && load(listing.parent)}
            disabled={!listing?.parent}
            title="Up to parent folder (Alt+Up)"
          >
            <ArrowUp className="h-4 w-4" />
          </button>

          {/* ADDRESS BAR */}
          <div
            className="ml-1 flex h-7 min-w-0 flex-1 cursor-text items-center border border-[#d9d9d9] bg-white px-1 hover:border-[#0078d7]"
            onClick={() => {
              if (editingAddress || !listing) return;
              setAddressText(listing.path);
              setEditingAddress(true);
            }}
          >
            {editingAddress ? (
              <input
                autoFocus
                value={addressText}
                onChange={(e) => setAddressText(e.target.value)}
                onFocus={(e) => e.currentTarget.select()}
                onBlur={() => setEditingAddress(false)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    setEditingAddress(false);
                    load(addressText.trim());
                  } else if (e.key === "Escape") {
                    e.stopPropagation();
                    setEditingAddress(false);
                  }
                }}
                className="h-full w-full bg-transparent px-1 text-[13px] outline-none"
              />
            ) : (
              <div className="flex min-w-0 items-center overflow-hidden whitespace-nowrap text-[13px]">
                <Monitor className="mx-1 h-3.5 w-3.5 shrink-0 text-[#555]" />
                <ChevronRight className="h-3 w-3 shrink-0 text-[#777]" />
                {crumbs.map((c, i) => (
                  <React.Fragment key={c.path}>
                    <button
                      className="px-1 hover:bg-[#e5f3ff]"
                      onClick={(e) => {
                        e.stopPropagation();
                        load(c.path);
                      }}
                    >
                      {c.label}
                    </button>
                    {i < crumbs.length - 1 && (
                      <ChevronRight className="h-3 w-3 shrink-0 text-[#777]" />
                    )}
                  </React.Fragment>
                ))}
              </div>
            )}
          </div>

          {/* SEARCH */}
          <div className="ml-1 flex h-7 w-52 items-center gap-1 border border-[#d9d9d9] bg-white px-2 hover:border-[#0078d7]">
            <input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder={`Search ${folderName}`}
              className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-[#777]"
            />
            <Search className="h-3.5 w-3.5 shrink-0 text-[#555]" />
          </div>
        </div>

        {/* VIEW ROW */}
        <div className="flex items-center justify-end gap-1 border-b border-[#e0e0e0] px-2 py-1">
          <button
            className={`${iconBtn} ${view === "icons" ? "bg-[#cce8ff]" : ""}`}
            onClick={() => setView("icons")}
            title="Large icons"
          >
            <LayoutGrid className="h-4 w-4" />
          </button>
          <button
            className={`${iconBtn} ${view === "list" ? "bg-[#cce8ff]" : ""}`}
            onClick={() => setView("list")}
            title="List"
          >
            <List className="h-4 w-4" />
          </button>
        </div>

        <div className="flex min-h-0 flex-1">
          {/* NAVIGATION PANE */}
          <div className="w-52 shrink-0 overflow-y-auto border-r border-[#e0e0e0] py-2">
            <div className="flex items-center gap-2 px-3 py-1 text-[13px] font-semibold text-[#444]">
              <Star className="h-4 w-4 fill-[#2b7cd3] text-[#2b7cd3]" />
              Quick access
            </div>
            {listing?.places.map((p) =>
              navItem(
                p.name,
                p.path,
                <Folder className="h-4 w-4 shrink-0 fill-[#f4c542] text-[#d9a21b]" />,
                p.id,
              ),
            )}

            <div className="mt-3 flex items-center gap-2 px-3 py-1 text-[13px] font-semibold text-[#444]">
              <Monitor className="h-4 w-4 text-[#2b7cd3]" />
              This PC
            </div>
            {listing?.drives.map((d) =>
              navItem(
                `Local Disk (${d.slice(0, 2)})`,
                d,
                <HardDrive className="h-4 w-4 shrink-0 text-[#666]" />,
                d,
              ),
            )}
          </div>

          {/* FILE AREA */}
          <div
            className="min-w-0 flex-1 overflow-y-auto bg-white p-2"
            onClick={() => setSelected(new Set())}
          >
            {error && (
              <div className="mb-2 border border-[#e0b4b4] bg-[#fff6f6] px-3 py-2 text-xs text-[#9f3a38]">
                {error}
              </div>
            )}
            {loading && !listing && (
              <div className="p-3 text-xs text-[#666]">Loading…</div>
            )}

            {view === "icons" ? (
              <div className="grid grid-cols-[repeat(auto-fill,minmax(112px,1fr))] gap-1">
                {visibleDirs.map((d) => (
                  <div
                    key={d.path}
                    onClick={(e) => {
                      e.stopPropagation();
                      select(d, e);
                    }}
                    onDoubleClick={() => load(d.path)}
                    title={d.name}
                    className={`flex cursor-default flex-col items-center gap-1 border p-2 ${
                      selected.has(d.path)
                        ? "border-[#99d1ff] bg-[#cce8ff]"
                        : "border-transparent hover:bg-[#e5f3ff]"
                    }`}
                  >
                    <Folder className="h-20 w-20 fill-[#f4c542] stroke-[1] text-[#d9a21b]" />
                    <span className="line-clamp-2 w-full break-words text-center text-[12px] leading-tight">
                      {d.name}
                    </span>
                  </div>
                ))}
                {visibleImages.map((img) => (
                  <div
                    key={img.path}
                    onClick={(e) => {
                      e.stopPropagation();
                      select(img, e);
                    }}
                    title={img.name}
                    className={`flex cursor-default flex-col items-center gap-1 border p-2 ${
                      selected.has(img.path)
                        ? "border-[#99d1ff] bg-[#cce8ff]"
                        : "border-transparent hover:bg-[#e5f3ff]"
                    }`}
                  >
                    <div className="flex h-20 w-full items-center justify-center overflow-hidden">
                      <img
                        src={"file:///" + sanitizePath(img.path)}
                        alt={img.name}
                        loading="lazy"
                        draggable="false"
                        className="max-h-20 max-w-full border border-[#d0d0d0] bg-[#f3f3f3] object-contain shadow-sm"
                        onError={(e) => {
                          (e.target as HTMLElement).style.display = "none";
                        }}
                      />
                    </div>
                    <span className="line-clamp-2 w-full break-words text-center text-[12px] leading-tight">
                      {img.name}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="flex flex-col">
                {entries.map((en) => {
                  const isDir = visibleDirs.includes(en);
                  return (
                    <div
                      key={en.path}
                      onClick={(e) => {
                        e.stopPropagation();
                        select(en, e);
                      }}
                      onDoubleClick={isDir ? () => load(en.path) : undefined}
                      className={`flex cursor-default items-center gap-2 border px-2 py-0.5 text-[13px] ${
                        selected.has(en.path)
                          ? "border-[#99d1ff] bg-[#cce8ff]"
                          : "border-transparent hover:bg-[#e5f3ff]"
                      }`}
                    >
                      {isDir ? (
                        <Folder className="h-4 w-4 shrink-0 fill-[#f4c542] text-[#d9a21b]" />
                      ) : (
                        <ImageIcon className="h-4 w-4 shrink-0 text-[#2b7cd3]" />
                      )}
                      <span className="truncate">{en.name}</span>
                    </div>
                  );
                })}
              </div>
            )}

            {listing && !loading && !error && entries.length === 0 && (
              <div className="p-6 text-center text-[13px] text-[#777]">
                {filter
                  ? "No items match your search."
                  : "This folder is empty."}
              </div>
            )}
          </div>
        </div>

        {/* BOTTOM BAR */}
        <div className="border-t border-[#e0e0e0] bg-[#f0f0f0] px-3 py-3">
          <div className="flex items-center gap-3">
            <label className="w-16 text-[13px]">Folder:</label>
            <input
              readOnly
              value={folderFieldValue}
              className="h-7 min-w-0 flex-1 border border-[#7a7a7a] bg-white px-2 text-[13px] outline-none"
            />
            <button
              onClick={confirm}
              disabled={!target}
              className="h-7 min-w-[96px] border border-[#0078d7] bg-[#e1e1e1] px-3 text-[13px] hover:bg-[#e5f1fb] disabled:opacity-50"
            >
              Select Folder
            </button>
            <button
              onClick={onClose}
              className="h-7 min-w-[96px] border border-[#adadad] bg-[#e1e1e1] px-3 text-[13px] hover:border-[#0078d7] hover:bg-[#e5f1fb]"
            >
              Cancel
            </button>
          </div>
          <div className="mt-2 pl-[76px] text-[11px] text-[#666]">
            {listing?.images.length ?? 0} images in this folder ·{" "}
            {selectedImages.length > 1
              ? `${selectedImages.length} images picked: only these will be used`
              : "Ctrl+click or Shift+click images to use only some of them"}
          </div>
        </div>
      </div>
    </div>
  );
}
