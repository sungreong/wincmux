"use strict";
(() => {
  function mount(root, pane, anchor, direction) {
    if (!anchor) {
      root.append(pane);
      return;
    }
    const horizontal = direction === "left" || direction === "right";
    const before = direction === "left" || direction === "up";
    const split = createSplit(horizontal);
    inheritGridCell(anchor, split);
    anchor.replaceWith(split);
    split.prepend(before ? pane : anchor);
    split.append(before ? anchor : pane);
  }

  function createSplit(right) {
    const split = document.createElement("div");
    split.className = "pane-split";
    split.dataset.direction = right ? "right" : "down";
    const divider = document.createElement("div");
    divider.className = "pane-split-divider";
    divider.tabIndex = 0;
    divider.setAttribute("role", "separator");
    divider.setAttribute("aria-orientation", right ? "vertical" : "horizontal");
    divider.setAttribute("aria-label", "분할 pane 크기 조절");
    split.append(divider);

    const extent = () => right ? split.clientWidth : split.clientHeight;
    const resize = size => {
      const total = extent() - (right ? divider.offsetWidth : divider.offsetHeight);
      if (total <= 0) return;
      const min = Math.min(170, total / 2);
      const first = Math.max(min, Math.min(total - min, size));
      split.style.setProperty("--split-first", `${first}px`);
      split.style.setProperty("--split-grow", "0");
      if (split.classList.contains("pane-grid-split")) split.firstElementChild.style.flex = `0 1 ${first}px`;
    };
    window.wincmuxViewerPanel.bindDivider(divider, event => {
      const rect = split.getBoundingClientRect();
      resize(right ? event.clientX - rect.left : event.clientY - rect.top);
    }, delta => resize((right ? split.firstElementChild.clientWidth : split.firstElementChild.clientHeight) + delta));
    divider.addEventListener("dblclick", () => reset(split));
    return split;
  }

  function remove(pane) {
    const parent = pane.parentElement;
    if (!parent?.classList.contains("pane-split")) {
      pane.remove();
      return;
    }
    const sibling = parent.firstElementChild === pane ? parent.lastElementChild : parent.firstElementChild;
    inheritGridCell(parent, sibling);
    parent.replaceWith(sibling);
  }

  function inheritGridCell(from, to) {
    const size = from.style.getPropertyValue("--pane-grid-cell");
    if (size) to.style.setProperty("--pane-grid-cell", size);
    else to.style.removeProperty("--pane-grid-cell");
    to.style.flex = from.style.flex;
    from.style.removeProperty("flex");
  }

  function reset(split) {
    split.style.removeProperty("--split-first");
    split.style.removeProperty("--split-grow");
    if (split.classList.contains("pane-grid-split")) split.firstElementChild.style.removeProperty("flex");
  }

  function move(root, pane, anchor, direction) {
    if (pane === anchor || !root.contains(pane) || !root.contains(anchor) ||
        !["left", "right", "up", "down"].includes(direction)) return false;
    remove(pane);
    mount(root, pane, anchor, direction);
    return true;
  }

  function equalize(root) {
    for (const split of root.querySelectorAll(".pane-split")) reset(split);
  }

  function combine(nodes, horizontal) {
    if (nodes.length === 1) return nodes[0];
    const middle = Math.floor(nodes.length / 2);
    const split = createSplit(horizontal);
    split.prepend(combine(nodes.slice(0, middle), horizontal));
    split.append(combine(nodes.slice(middle), horizontal));
    window.wincmuxPaneArrangement.setWeights(split, middle, nodes.length - middle);
    return split;
  }

  function arrange(root, rows) {
    for (const pane of rows.flat()) pane.style.removeProperty("flex");
    root.replaceChildren(combine(rows.map(row => combine(row, true)), false));
  }

  function updateGridWidth(root) {
    function columns(node) {
      if (node.classList.contains("pane")) return 1;
      if (node.dataset.direction === "right") return columns(node.firstElementChild) + columns(node.lastElementChild);
      return Math.max(0, ...[...node.children].map(columns));
    }
    const count = root.querySelector(".pane-grid-split") ? columns(root) : 0;
    if (count) root.style.setProperty("--pane-grid-columns", count);
    else root.style.removeProperty("--pane-grid-columns");
    root.classList.toggle("pane-grid-root", count > 0);
  }

  window.wincmuxRemoteLayout = { mount, remove, move, equalize, arrange, updateGridWidth };
})();
