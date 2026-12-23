/**
 * NOT FOR PROFIT — ZK-Voting is a civic public good. Not a commercial product.
 *
 * Uploading pictures and fonts in Site admin (src/files.mjs). A picture is drawn anew in this
 * browser before it leaves it: that takes out what a camera wrote into it, such as where the photo
 * was taken, turns an SVG into a picture that cannot do anything, and makes it no larger than needed.
 */

import { present } from "./nodes.js";

const load = (src) =>
  new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("This file is not a picture that this browser can show."));
    img.src = src;
  });

const asDataUrl = (file) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("The file could not be read."));
    reader.readAsDataURL(file);
  });

/** The picture in a size, on a canvas. `square`: with room around it instead of cut off. */
function draw(img, width, height, { square = false } = {}) {
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = [width, height];
  const [w, h] = [img.naturalWidth || width, img.naturalHeight || height];
  const scale = square ? Math.min(width / w, height / h) : 1;
  const [dw, dh] = square ? [w * scale, h * scale] : [width, height];
  const pen = canvas.getContext("2d");
  pen.imageSmoothingQuality = "high";
  pen.drawImage(img, (width - dw) / 2, (height - dh) / 2, dw, dh);
  return canvas;
}

const bytesOf = (canvas, type, quality) => new Promise((resolve) => canvas.toBlob(resolve, type, quality));

/** PNG, or JPEG for a photo where PNG would be large and nothing shows through. */
async function pack(canvas) {
  const png = await bytesOf(canvas, "image/png");
  if (png.size < 300_000) return png;
  const { data } = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
  for (let i = 3; i < data.length; i += 4 * 97) if (data[i] < 255) return png;
  const jpeg = await bytesOf(canvas, "image/jpeg", 0.86);
  return jpeg.size < png.size ? jpeg : png;
}

/** @param {{ call: Function }} env @returns {Promise<{ sha: string, url: string }>} */
async function send({ call }, blob, name) {
  const { file } = await call("POST", `/api/site-admin/files?name=${encodeURIComponent(name)}`, blob, { "content-type": "application/octet-stream" });
  return file;
}

/** One picture, at most `max` points on its longer side. */
export async function uploadPicture(env, file, { max = 1600 } = {}) {
  const img = await load(await asDataUrl(file));
  // An SVG has no size of its own: draw it large enough.
  const vector = /svg/.test(file.type);
  const [w, h] = [img.naturalWidth || 512, img.naturalHeight || 512];
  const scale = vector ? max / Math.max(w, h) : Math.min(1, max / Math.max(w, h));
  return send(env, await pack(draw(img, Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale)))), file.name.replace(/\.\w+$/, ""));
}

/** The site's icon in every size that browsers and phones ask for. */
export async function uploadIcon(env, file, sizes = [32, 180, 192, 512]) {
  const img = await load(await asDataUrl(file));
  if (!/svg/.test(file.type) && Math.min(img.naturalWidth, img.naturalHeight) < 180) throw new Error("Take a larger picture for the icon: at least 180 by 180 points, better 512.");
  const out = {};
  for (const size of sizes) out[size] = (await send(env, await bytesOf(draw(img, size, size, { square: true }), "image/png"), `icon ${size}`)).sha;
  return out;
}

export const uploadFont = (env, file) => send(env, file, file.name);

/**
 * A field with what is chosen now, a button to choose another file, and one to go back.
 * @param {{ h: Function, call: Function, say: Function }} env
 * @param {{ id: string, label: string, hint: string, accept?: string, now: string | null, text?: string, onFile: (f: File) => Promise<void>, onRemove: () => void }} f
 */
export function fileField(env, { id, label, hint, accept = "image/*", now, text = "", onFile, onRemove }) {
  const { h, say } = env;
  const input = h("input", {
    type: "file",
    id,
    accept,
    onchange: async () => {
      const [file] = input.files;
      if (!file) return;
      input.disabled = true;
      say("Uploading\u2026");
      try {
        await onFile(file);
      } catch (err) {
        say(err.message, true);
      }
      input.disabled = false;
      input.value = "";
    },
  });
  return h(
    "div",
    { class: "sa-field sa-file" },
    h("label", { for: id, text: label }),
    now || text ? h("div", { class: "sa-row" }, now ? h("img", { src: now, alt: `${label} now`, class: "sa-file-now" }) : h("span", { class: "sa-code", text }), h("button", { type: "button", class: "btn btn-secondary", text: "Remove", onclick: onRemove })) : null,
    input,
    h("span", { class: "sa-hint", text: hint })
  );
}

const size = (n) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** Site admin > Pictures and files: everything that is uploaded, with its address. */
export async function renderFilesView(env) {
  const { h, view, call, say, confirmDialog } = env;
  const data = await call("GET", "/api/site-admin/files");
  const again = () => renderFilesView(env);
  const add = fileField(env, {
    id: "sa-file-add",
    label: "Add a picture",
    hint: "PNG, JPEG, WebP or SVG. Then use its address in the landing page, in a page of yours or in custom HTML.",
    now: null,
    onFile: async (file) => {
      const up = await uploadPicture(env, file, { max: 2000 });
      await again();
      say(`Uploaded: ${up.name}.`);
    },
    onRemove: () => {},
  });
  view.replaceChildren(...present(
    h("section", { class: "sa-card" }, add, h("p", { class: "sa-hint", text: `${size(data.room.used)} of ${size(data.room.all)} in use.` })),
    data.files.length
      ? h(
          "ul",
          { class: "sa-files" },
          data.files.map((f) =>
            h(
              "li",
              { class: "sa-card" },
              f.kind === "picture" ? h("img", { src: f.url, alt: f.name, loading: "lazy" }) : h("p", { class: "sa-file-font", text: "Font" }),
              h("p", {}, h("strong", { text: f.name }), h("br"), h("span", { class: "sa-hint", text: `${f.width ? `${f.width} \u00d7 ${f.height}, ` : ""}${size(f.bytes)}${f.usedBy.length ? `. In use: ${f.usedBy.join(", ")}` : ""}` })),
              h("label", { class: "sa-field" }, "Address", h("input", { type: "text", readonly: true, value: f.url, onfocus: (e) => e.target.select() })),
              h("button", {
                type: "button",
                class: "btn btn-secondary",
                text: "Delete",
                disabled: f.usedBy.length > 0,
                onclick: async () => {
                  if (!(await confirmDialog(`Delete ${f.name}?`, [h("p", { text: "Pages that use its address by hand will show nothing there." })], "Delete"))) return;
                  try {
                    await call("DELETE", `/api/site-admin/files/${f.sha}`);
                    await again();
                    say("Deleted.");
                  } catch (err) {
                    say(err.message, true);
                  }
                },
              })
            )
          )
        )
      : h("p", { text: "Nothing is uploaded yet." })
  ));
}
