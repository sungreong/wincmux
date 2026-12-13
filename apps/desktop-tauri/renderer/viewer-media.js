(() => {
  const html = (container, source) => {
    const frame = document.createElement("iframe");
    frame.className = "viewer-media-frame";
    frame.title = "HTML 미리보기";
    frame.setAttribute("sandbox", "");
    frame.srcdoc = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:">${source}`;
    container.append(frame);
  };
  const pdf = (container, dataUrl) => {
    const frame = document.createElement("iframe");
    frame.className = "viewer-media-frame";
    frame.title = "PDF 미리보기";
    const encoded = dataUrl.split(",", 2)[1];
    const decoded = atob(encoded);
    const bytes = Uint8Array.from(decoded, character => character.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
    frame.src = url;
    const observer = new MutationObserver(() => {
      if (!frame.isConnected) { URL.revokeObjectURL(url); observer.disconnect(); }
    });
    observer.observe(container, { childList: true });
    container.append(frame);
  };
  const image = (container, dataUrl, alt) => {
    const t = key => window.wincmuxI18n.t(key);
    const viewer = document.createElement("section");
    viewer.className = "image-inspector";
    const toolbar = document.createElement("div");
    toolbar.className = "image-controls";
    const viewport = document.createElement("div");
    viewport.className = "image-viewport";
    viewport.tabIndex = 0;
    viewport.setAttribute("aria-label",alt);
    const picture = document.createElement("img");
    picture.alt = alt;
    const info = document.createElement("small");
    info.setAttribute("role","status");
    info.textContent = t("Loading image…");
    let scale = null;
    function button(label, action) {
      const node = document.createElement("button");
      node.type = "button";
      node.textContent = label;
      node.onclick = action;
      toolbar.append(node);
      return node;
    }
    function setScale(value) {
      scale = value;
      picture.style.width = value === null ? "" : Math.max(1, Math.round(picture.naturalWidth * value)) + "px";
      viewer.classList.toggle("image-fit",value === null);
      fit.setAttribute("aria-pressed",String(value === null));
      original.setAttribute("aria-pressed",String(value === 1));
      minus.disabled = value !== null && value <= 0.1;
      plus.disabled = value !== null && value >= 8;
      info.textContent = picture.naturalWidth + " × " + picture.naturalHeight + " px" +
        (value === null ? "" : " · " + Math.round(value * 100) + "%");
    }
    function zoom(factor) {
      const current = scale ?? picture.getBoundingClientRect().width / picture.naturalWidth;
      setScale(Math.max(0.1, Math.min(8, current * factor)));
    }
    const fit = button(t("Fit image"),()=>setScale(null));
    const original = button("100%",()=>setScale(1));
    original.title = t("Original size");
    const minus = button("−",()=>zoom(1/1.5));
    const plus = button("+",()=>zoom(1.5));
    minus.setAttribute("aria-label",t("Zoom out"));
    plus.setAttribute("aria-label",t("Zoom in"));
    const background = document.createElement("select");
    background.setAttribute("aria-label",t("Image background"));
    for (const [value,label] of [["grid","Transparency grid"],["light","White background"],["dark","Dark background"]]) {
      background.add(new Option(t(label),value));
    }
    background.onchange = () => { viewport.dataset.background = background.value; };
    toolbar.append(background);
    const wide = button(t("Expand preview"),()=>{
      const expanded = viewer.classList.toggle("wide-image");
      wide.textContent = t(expanded ? "Show file list" : "Expand preview");
      wide.setAttribute("aria-pressed",String(expanded));
    });
    wide.setAttribute("aria-pressed","false");
    for (const node of [fit,original,minus,plus]) node.disabled = true;
    picture.onload = () => {
      fit.disabled = original.disabled = false;
      setScale(null);
    };
    picture.onerror = () => {
      viewport.hidden = true;
      toolbar.hidden = true;
      info.textContent = t("This image could not be decoded.");
    };
    viewport.append(picture);
    viewer.append(toolbar,info,viewport);
    container.append(viewer);
    picture.src = dataUrl;
  };
  window.wincmuxViewerMedia = { html, pdf, image };
})();
