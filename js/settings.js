// Settings panel generated from CONFIG's SCHEMA.
import { SCHEMA, DEFAULTS, saveConfig } from "./config.js";

export function buildSettings(form, cfg) {
  form.replaceChildren();
  for (const [group, fields] of SCHEMA) {
    const fs = document.createElement("fieldset");
    const lg = document.createElement("legend"); lg.textContent = group; fs.append(lg);
    for (const [key, label, type, opts] of fields) {
      const row = document.createElement("label"); row.className = "f";
      const span = document.createElement("span"); span.textContent = label;
      let input;
      if (type === "select") {
        input = document.createElement("select");
        for (const o of opts) { const op = document.createElement("option"); op.value = o; op.textContent = o; input.append(op); }
        input.value = cfg[key];
      } else {
        input = document.createElement("input");
        input.type = type === "bool" ? "checkbox" : type === "number" ? "number" : type === "secret" ? "password" : "text";
        if (type === "number") input.step = "any";
        if (type === "secret") input.autocomplete = "off";
        if (type === "bool") input.checked = !!cfg[key]; else input.value = cfg[key];
      }
      input.id = `cfg-${key}`; input.dataset.key = key; input.dataset.type = type;
      row.append(span, input);
      fs.append(row);
    }
    form.append(fs);
  }
}

export function readSettings(form, cfg) {
  const next = { ...cfg };
  for (const el of form.querySelectorAll("[data-key]")) {
    const k = el.dataset.key, t = el.dataset.type;
    if (t === "bool") next[k] = el.checked;
    else if (t === "number") { const v = parseFloat(el.value); if (Number.isFinite(v)) next[k] = v; }
    else next[k] = el.value.trim();
  }
  next.historyBars = Math.max(1000, Math.round(next.historyBars));
  return next;
}

export function persist(cfg) { return saveConfig(cfg); }
export const defaults = () => ({ ...DEFAULTS });
