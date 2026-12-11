import type { EditableElement, PageNode } from "@webpilot/wpr-schema";

/**
 * Compute blast radius from component import graph:
 * files imported by 2+ page entry files are shared_component.
 */
export function applyBlastRadius(pages: PageNode[]): PageNode[] {
  const fileToPageCount = new Map<string, Set<string>>();

  for (const page of pages) {
    for (const section of page.sections) {
      const file = section.componentFile;
      const set = fileToPageCount.get(file) ?? new Set<string>();
      set.add(page.pageId);
      fileToPageCount.set(file, set);
    }
  }

  return pages.map((page) => ({
    ...page,
    sections: page.sections.map((section) => {
      const routeCount = fileToPageCount.get(section.componentFile)?.size ?? 1;
      const blastRadius = routeCount > 1 ? "shared_component" : "single_page";
      return {
        ...section,
        elements: section.elements.map(
          (el: EditableElement): EditableElement => ({
            ...el,
            editability: {
              ...el.editability,
              blastRadius,
              sharedRouteCount: routeCount
            }
          })
        )
      };
    })
  }));
}
