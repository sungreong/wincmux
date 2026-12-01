"use strict";
(() => {
  function rows(items, axis, count) {
    if (!Number.isInteger(count) || count < 1 || count > items.length) return [];
    if (axis === "columns") {
      return Array.from({ length: Math.ceil(items.length / count) }, (_, index) =>
        items.slice(index * count, (index + 1) * count));
    }
    const width = Math.floor(items.length / count);
    const extra = items.length % count;
    return Array.from({ length: count }, (_, index) => {
      const start = index * width + Math.min(index, extra);
      return items.slice(start, start + width + Number(index < extra));
    });
  }

  const dialog = document.createElement("dialog");
  dialog.className = "pane-arrangement";
  dialog.setAttribute("aria-labelledby", "paneArrangementTitle");
  dialog.innerHTML = `
    <form>
      <h2 id="paneArrangementTitle">Arrange panes</h2>
      <div class="pane-arrangement-options">
        <label><input type="radio" name="axis" value="current" checked autofocus> Equalize current arrangement</label>
        <label><input type="radio" name="axis" value="columns"> Fixed columns</label>
        <label><input type="radio" name="axis" value="rows"> Fixed rows</label>
      </div>
      <label class="pane-arrangement-count" hidden><span></span><input type="number" min="1" step="1" required value="2"></label>
      <p class="pane-arrangement-preview" role="status" hidden></p>
      <p class="pane-arrangement-error" role="alert" hidden></p>
      <div class="pane-arrangement-actions">
        <button type="button" data-cancel>Cancel</button>
        <button type="submit">Apply</button>
      </div>
    </form>`;
  document.body.append(dialog);
  const form = dialog.querySelector("form");
  const fields = form.elements;
  const countLabel = dialog.querySelector(".pane-arrangement-count");
  const input = countLabel.querySelector("input");
  const preview = dialog.querySelector(".pane-arrangement-preview");
  const error = dialog.querySelector(".pane-arrangement-error");
  const cancel = dialog.querySelector("[data-cancel]");
  const apply = dialog.querySelector("[type=submit]");
  let context;
  let pending = false;

  function update() {
    const axis = fields.axis.value;
    countLabel.hidden = input.disabled = axis === "current";
    countLabel.querySelector("span").textContent = axis === "rows" ? "Number of rows" : "Number of columns";
    const plan = rows(context.items, axis, input.valueAsNumber);
    preview.hidden = axis === "current" || !plan.length;
    preview.textContent = preview.hidden ? "" : `${plan.length} × ${Math.max(...plan.map(row => row.length))}`;
    apply.disabled = !input.disabled && !input.validity.valid;
  }
  form.addEventListener("input", update);
  cancel.addEventListener("click", () => dialog.close());
  dialog.addEventListener("cancel", event => { if (pending) event.preventDefault(); });
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (pending) return;
    const axis = fields.axis.value;
    if (axis !== "current" && !input.reportValidity()) return;
    pending = cancel.disabled = apply.disabled = true;
    error.hidden = true;
    try {
      if (axis === "current") await context.equalize();
      else await context.arrange(rows(context.items, axis, input.valueAsNumber));
      dialog.close();
    } catch (cause) {
      error.textContent = window.wincmuxI18n.t(String(cause?.message ?? cause));
      error.hidden = false;
    } finally {
      pending = cancel.disabled = false;
      update();
    }
  });

  function open(options) {
    if (dialog.open || options.items.length < 2) return;
    context = options;
    fields.axis.value = "current";
    input.value = "2";
    input.max = options.items.length;
    error.hidden = true;
    update();
    dialog.showModal();
    fields.axis[0].focus();
  }

  function setWeights(split, first, second) {
    split.classList.add("pane-grid-split");
    split.firstElementChild.style.setProperty("--pane-grid-cell", first);
    split.lastElementChild.style.setProperty("--pane-grid-cell", second);
  }

  window.wincmuxPaneArrangement = { open, setWeights };
})();
