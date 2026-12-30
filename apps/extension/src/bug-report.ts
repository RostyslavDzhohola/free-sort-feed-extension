type Point = { x: number; y: number };
type Mark = { start: Point; end: Point };

// The picker can include the side panel itself. Never leave a sharing session
// running while the user edits the report, even if the frame can't be read.
export async function captureScreenshot(): Promise<ImageBitmap> {
  const stream = await navigator.mediaDevices.getDisplayMedia({ video: { displaySurface: "window" }, audio: false });
  try {
    const track = stream.getVideoTracks()[0];
    if (!track) throw new Error("Missing screen track");
    // Chromium exposes grabFrame(), which is missing from TypeScript’s DOM library.
    const capture = new ImageCapture(track) as ImageCapture & { grabFrame(): Promise<ImageBitmap> };
    return await capture.grabFrame();
  } finally {
    for (const track of stream.getTracks()) track.stop();
  }
}

export function bugReportUrl(address: string, description: string, version: string): string {
  const body = description.trim().replace(/\r?\n/g, "\r\n") + "\r\n\r\nOutliers " + version;
  return "mailto:" + address + "?subject=Outliers%20bug%20report&body=" + encodeURIComponent(body);
}

function png(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("Cannot encode screenshot")), "image/png");
  });
}

export function setupBugReport(emailLink: HTMLAnchorElement, openMailto: (url: string) => Promise<void>): void {
  const button = (name: string) => document.getElementById("bug-" + name) as HTMLButtonElement;
  const launch = button("btn");
  const retake = button("retake");
  const undo = button("undo");
  const remove = button("remove");
  const save = button("save");
  const submit = button("submit");
  const dialog = document.getElementById("bug-dialog") as HTMLDialogElement;
  const form = document.getElementById("bug-form") as HTMLFormElement;
  const description = document.getElementById("bug-description") as HTMLTextAreaElement;
  const preview = document.getElementById("bug-preview")!;
  const canvas = document.getElementById("bug-canvas") as HTMLCanvasElement;
  const note = document.getElementById("bug-note")!;
  const status = document.getElementById("bug-status")!;
  const address = emailLink.pathname;
  let reportGeneration = 0;
  let screenshot: ImageBitmap | null = null;
  let attachManually = false;
  let drag: Mark | null = null;
  const marks: Mark[] = [];

  function draw(): void {
    undo.disabled = marks.length === 0;
    if (!screenshot) return;
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(screenshot, 0, 0);
    const stroke = Math.max(2, canvas.width / 155);
    for (const { start, end } of drag ? [...marks, drag] : marks) {
      ctx.beginPath();
      ctx.ellipse((start.x + end.x) / 2, (start.y + end.y) / 2,
        Math.abs(start.x - end.x) / 2, Math.abs(start.y - end.y) / 2, 0, 0, 2 * Math.PI);
      ctx.lineWidth = stroke * 1.65;
      ctx.strokeStyle = "white";
      ctx.stroke();
      ctx.lineWidth = stroke;
      ctx.strokeStyle = "#ed2648";
      ctx.stroke();
    }
  }

  function setScreenshot(frame: ImageBitmap | null): void {
    screenshot?.close();
    screenshot = frame;
    attachManually = false;
    drag = null;
    marks.length = 0;
    canvas.width = frame?.width ?? 0;
    canvas.height = frame?.height ?? 0;
    preview.hidden = undo.hidden = save.hidden = remove.hidden = !frame;
    retake.textContent = frame ? "Retake" : "Add screenshot";
    note.textContent = frame
      ? "Check for private details. We’ll copy the image and open a draft to " + address + ". Paste the image there and press Send."
      : "Open a draft to " + address + " without a screenshot. Review it and press Send in your mail app.";
    submit.textContent = frame ? "Copy & open draft" : "Open email draft";
    status.textContent = "";
    draw();
  }

  async function capture(): Promise<void> {
    const retaking = dialog.open;
    launch.disabled = true;
    dialog.classList.add("capturing");
    try {
      const frame = await captureScreenshot();
      if (retaking && !dialog.open) return frame.close();
      setScreenshot(frame);
    } catch {
      if (!screenshot) setScreenshot(null);
      status.textContent = screenshot ? "Kept your previous screenshot." : "No screenshot captured. Try again or continue with text only.";
    } finally {
      launch.disabled = false;
      dialog.classList.remove("capturing");
      if (!retaking) dialog.showModal();
    }
  }

  launch.addEventListener("click", capture);
  retake.addEventListener("click", capture);
  remove.addEventListener("click", () => setScreenshot(null));
  button("close").addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => {
    // Escape can close the dialog while a clipboard write or mail request is pending.
    reportGeneration++;
    form.inert = false;
    setScreenshot(null);
    form.reset();
    submit.disabled = true;
  });

  // Keep marks in source pixels so resizing the panel never changes the export.
  function point(event: PointerEvent): Point {
    const rect = canvas.getBoundingClientRect();
    return {
      x: canvas.width * Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)),
      y: canvas.height * Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height)),
    };
  }
  canvas.addEventListener("pointerdown", event => {
    if (event.button !== 0 || drag) return;
    canvas.setPointerCapture(event.pointerId);
    drag = { start: point(event), end: point(event) };
    status.textContent = "";
  });
  canvas.addEventListener("pointermove", event => {
    if (!drag || !canvas.hasPointerCapture(event.pointerId)) return;
    drag.end = point(event);
    draw();
  });
  canvas.addEventListener("pointerup", event => {
    if (!drag || !canvas.hasPointerCapture(event.pointerId)) return;
    const { start } = drag;
    const end = point(event);
    if (Math.abs(end.x - start.x) > 2 && Math.abs(end.y - start.y) > 2) marks.push({ start, end });
    drag = null;
    draw();
  });
  canvas.addEventListener("lostpointercapture", () => {
    drag = null;
    draw();
  });
  undo.addEventListener("click", () => {
    marks.pop();
    status.textContent = "";
    draw();
  });
  save.addEventListener("click", () => {
    const link = document.createElement("a");
    link.href = canvas.toDataURL("image/png");
    link.download = "outliers-bug.png";
    link.click();
  });

  description.addEventListener("input", () => {
    submit.disabled = !description.value.trim();
    status.textContent = "";
  });
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (submit.disabled || !description.value.trim()) return;
    const generation = reportGeneration;
    const isCurrent = () => dialog.open && generation === reportGeneration;
    submit.disabled = true;
    form.inert = true;
    try {
      if (screenshot && !attachManually) {
        try {
          await navigator.clipboard.write([new ClipboardItem({ "image/png": png(canvas) })]);
        } catch {
          if (!isCurrent()) return;
          attachManually = true;
          note.textContent = "Use Save PNG, then attach the file to your draft to " + address + " before sending.";
          submit.textContent = "Open email draft";
          status.textContent = "Couldn’t copy the screenshot. Save it as a PNG instead.";
          return;
        }
      }
      if (!isCurrent()) return;
      status.textContent = screenshot && !attachManually
        ? "Screenshot copied. Paste it in the draft and press Send."
        : "Press Send in your mail app to finish.";
      await openMailto(bugReportUrl(address, description.value, chrome.runtime.getManifest().version));
    } catch {
      if (isCurrent()) status.textContent = "Couldn’t open a draft. Email " + address + " manually.";
    } finally {
      if (isCurrent()) {
        form.inert = false;
        submit.disabled = !description.value.trim();
      }
    }
  });
}
