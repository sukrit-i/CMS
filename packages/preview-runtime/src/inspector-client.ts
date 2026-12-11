/**
 * Generates the lightweight browser inspector script injected into the separate-origin
 * preview iframe. Enforces strict `event.origin` validation in both directions and
 * highlights all DOM elements sharing a `data-wp-id`.
 */
export function getInspectorClientScript(allowedEditorOrigin: string): string {
  const originLiteral = JSON.stringify(allowedEditorOrigin);
  return `(() => {
  const ALLOWED_EDITOR_ORIGIN = ${originLiteral};
  let editMode = true;
  let selectedWpNodeId = null;

  function collectRects(wpNodeId) {
    if (!wpNodeId) return [];
    const selector = '[data-wp-id="' + CSS.escape(wpNodeId) + '"]';
    const nodes = Array.from(document.querySelectorAll(selector));
    return nodes.map((node) => {
      const r = node.getBoundingClientRect();
      return { left: r.left, top: r.top, width: r.width, height: r.height };
    });
  }

  function findTargetNode(rawTarget) {
    if (!(rawTarget instanceof Element)) return null;
    return rawTarget.closest("[data-wp-id]");
  }

  function postToEditor(payload) {
    if (!window.parent || window.parent === window) return;
    window.parent.postMessage(payload, ALLOWED_EDITOR_ORIGIN);
  }

  document.addEventListener("mousemove", (event) => {
    if (!editMode) return;
    const target = findTargetNode(event.target);
    if (!target) {
      postToEditor({ type: "WP_ELEMENT_HOVER", wpNodeId: null, rects: [] });
      return;
    }
    const wpNodeId = target.getAttribute("data-wp-id");
    postToEditor({
      type: "WP_ELEMENT_HOVER",
      wpNodeId,
      rects: collectRects(wpNodeId)
    });
  }, true);

  document.addEventListener("click", (event) => {
    if (!editMode) return;
    const target = findTargetNode(event.target);
    if (!target) return;
    event.preventDefault();
    event.stopPropagation();

    const wpNodeId = target.getAttribute("data-wp-id");
    selectedWpNodeId = wpNodeId;
    const tagName = target.tagName.toLowerCase();
    const wpIdx = target.getAttribute("data-wp-idx");
    const isImage = tagName === "img";

    postToEditor({
      type: "WP_ELEMENT_SELECTED",
      wpNodeId,
      wpIdx: wpIdx !== null ? Number(wpIdx) : undefined,
      tagName,
      rects: collectRects(wpNodeId),
      currentValue: isImage
        ? { src: target.getAttribute("src") || "", alt: target.getAttribute("alt") || "" }
        : (target.textContent || "").trim()
    });
  }, true);

  function notifyLayoutUpdate() {
    if (!selectedWpNodeId) return;
    postToEditor({
      type: "WP_SELECTION_RECTS_UPDATED",
      wpNodeId: selectedWpNodeId,
      rects: collectRects(selectedWpNodeId)
    });
  }

  window.addEventListener("scroll", notifyLayoutUpdate, true);
  window.addEventListener("resize", notifyLayoutUpdate);

  window.addEventListener("message", (event) => {
    if (event.origin !== ALLOWED_EDITOR_ORIGIN) return;
    const data = event.data;
    if (!data || typeof data !== "object") return;

    if (data.type === "WP_SET_EDIT_MODE") {
      editMode = Boolean(data.enabled);
      return;
    }

    if (data.type === "WP_APPLY_OPTIMISTIC_PATCH") {
      const { wpNodeId, patchType, newValue, newAlt } = data;
      if (!wpNodeId) return;
      const selector = '[data-wp-id="' + CSS.escape(wpNodeId) + '"]';
      const nodes = Array.from(document.querySelectorAll(selector));
      for (const node of nodes) {
        if (patchType === "replace_image" && node instanceof HTMLImageElement) {
          node.setAttribute("src", newValue);
          if (typeof newAlt === "string") {
            node.setAttribute("alt", newAlt);
          }
        } else if (patchType === "update_text") {
          node.textContent = newValue;
        }
      }
      if (selectedWpNodeId === wpNodeId) {
        notifyLayoutUpdate();
      }
    }
  });

  postToEditor({ type: "WP_INSPECTOR_READY", url: window.location.href });
})();
`;
}
