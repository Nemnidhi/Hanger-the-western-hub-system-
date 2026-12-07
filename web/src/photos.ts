import { ApiError } from "./api";

// Product photos from the phone or computer. A phone photo is 3-6 MB at 4000 px; the website shows it
// on phones, so it is shrunk to at most 2000 px on the long side as a JPEG before it is uploaded.

const LONG_SIDE = 2000;
const MAX_BYTES = 8 * 1024 * 1024;

/** Shrinks a photo to at most 2000 px on the long side as a JPEG; a small one is sent as it is. */
export async function shrink(file: File): Promise<Blob> {
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) throw new Error("Use a JPEG, PNG or WebP photo.");
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, LONG_SIDE / Math.max(bitmap.width, bitmap.height));
    if (scale === 1 && file.size < 1024 * 1024) return file;
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const context = canvas.getContext("2d")!;
    // A PNG with a see-through background would turn black as a JPEG: paint it white first.
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.86));
    return blob && blob.size < file.size ? blob : file;
  } catch {
    return file;
  }
}

/** Shrinks and uploads one photo; returns its address. */
export async function uploadPhoto(file: File): Promise<string> {
  const body = await shrink(file);
  if (body.size > MAX_BYTES) throw new Error("That photo is over 8 MB.");
  let response: Response;
  try {
    response = await fetch("/api/uploads", { method: "POST", credentials: "same-origin", headers: { "x-hanger-app": "1", "content-type": body.type || file.type }, body });
  } catch {
    // No reply at all: the connection dropped, or the phone no longer lets the page read the picture.
    throw new Error("The photo could not be sent: check the internet connection, or choose the photo again.");
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new ApiError(response.status, data?.error || "ERROR", data?.message || "Upload failed.");
  return data.url as string;
}
