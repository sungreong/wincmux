"use strict";
(() => {
  const extensions = new Map();
  for (const [type, list] of Object.entries({
    code: "js jsx mjs cjs ts tsx py rs go c h cpp hpp cs java kt rb php swift sh bash ps1 bat cmd html css scss vue svelte sql",
    document: "md mdx txt rst pdf doc docx odt",
    config: "json jsonc yaml yml toml ini conf cfg properties xml env lock",
    image: "png jpg jpeg gif bmp webp ico svg avif tif tiff",
    data: "csv tsv xls xlsx xlsm jsonl ndjson parquet sqlite sqlite3 db",
    archive: "zip gz tgz tar bz2 xz rar 7z"
  })) for (const extension of list.split(" ")) extensions.set(extension,type);
  window.wincmuxFileIcon = (node,path) => {
    const name = path.split(/[\\/]/).pop().toLowerCase();
    const config = [".gitignore",".gitattributes",".editorconfig",".dockerignore",".npmrc",".env","dockerfile","makefile"];
    const type = config.includes(name) || name.startsWith(".env.") ? "config"
      : name.lastIndexOf(".") > 0 ? extensions.get(name.split(".").pop()) : null;
    node.dataset.fileType = type || "generic";
    // Extension drives per-language icon colors in viewer-layout.css; names without one keep the type icon.
    const dot = name.lastIndexOf(".");
    if (dot > 0 && dot < name.length - 1) node.dataset.fileExt = name.slice(dot + 1);
    else delete node.dataset.fileExt;
  };
})();
