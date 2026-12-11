import { z } from "zod";

export const LineEndingSchema = z.enum(["\n", "\r\n"]);

export const QuoteStyleSchema = z.enum(['"', "'", "unquoted"]);

export const AttributeSpanSchema = z.object({
  start: z.number().int().nonnegative(),
  end: z.number().int().nonnegative(),
  quoteStyle: QuoteStyleSchema,
  rawStart: z.number().int().nonnegative(),
  rawEnd: z.number().int().nonnegative()
});

export const SourceBindingSchema = z.object({
  strategy: z.enum(["html_span", "html_segment_span", "html_attribute", "ast_span"]),
  /** Always relative to repository root (never relative to frontendDir). */
  filePath: z.string().min(1),
  parser: z.enum(["parse5-html", "babel-tsx", "json", "markdown"]),
  tagName: z.string().min(1),
  astPath: z.string().min(1),
  /** UTF-16 code unit start index in BOM/CRLF-normalized file content. */
  start: z.number().int().nonnegative(),
  /** UTF-16 code unit end index in BOM/CRLF-normalized file content. */
  end: z.number().int().nonnegative(),
  /** UTF-16 index immediately after `<tagName` for ephemeral `data-wp-id` injection. */
  openTagInsertOffset: z.number().int().nonnegative(),
  hasBom: z.boolean(),
  lineEnding: LineEndingSchema,
  line: z.number().int().positive(),
  column: z.number().int().nonnegative(),
  segmentIndex: z.number().int().nonnegative().optional(),
  attributeSpans: z.record(AttributeSpanSchema).optional(),
  /** UTF-16 offset before `>` in opening tag to insert missing attributes like `alt`. */
  attributeInsertOffset: z.number().int().nonnegative().optional()
});

export const ImageValueSchema = z.object({
  src: z.string(),
  alt: z.string(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional()
});

export const EditableElementSchema = z.object({
  elementId: z.string().min(1),
  wpNodeId: z.string().min(1),
  type: z.enum(["text", "image"]),
  tagName: z.string().min(1),
  segmentMode: z.enum(["single_text", "text_segment", "attribute"]),
  currentValue: z.union([z.string(), ImageValueSchema]),
  editability: z.object({
    status: z.enum(["editable", "guarded", "dynamic_locked"]),
    blastRadius: z.enum(["single_page", "shared_component"]).default("single_page"),
    sharedRouteCount: z.number().int().nonnegative().default(1),
    lockReason: z.string().optional()
  }),
  sourceBinding: SourceBindingSchema
});

export const SectionNodeSchema = z.object({
  sectionId: z.string().min(1),
  name: z.string().min(1),
  componentFile: z.string().min(1),
  elements: z.array(EditableElementSchema)
});

export const PageNodeSchema = z.object({
  pageId: z.string().min(1),
  route: z.string().min(1),
  title: z.string().min(1),
  entryFile: z.string().min(1),
  sections: z.array(SectionNodeSchema)
});

export const AssetDescriptorSchema = z.object({
  assetId: z.string().min(1),
  kind: z.enum(["local_static", "local_import", "remote_url"]),
  repoPath: z.string().optional(),
  publicUrl: z.string(),
  mimeType: z.string().optional()
});

export const WorkspaceCandidateSchema = z.object({
  frontendDir: z.string().min(1),
  installDir: z.string().min(1),
  framework: z.enum(["static-html", "vite-react", "nextjs-app", "astro", "unknown"]),
  packageManager: z.enum(["static", "pnpm", "npm", "yarn"]),
  packageName: z.string().nullable(),
  detectedBy: z.enum(["deploy_config", "dependency", "html_root", "manual"]),
  confidence: z.number().min(0).max(1),
  reason: z.string().min(1)
});

export const EnvRequirementSchema = z.object({
  name: z.string().min(1),
  source: z.enum(["env_example", "process_env"]),
  exampleValue: z.string().optional(),
  suggestedDummyValue: z.string()
});

export const WebsiteProjectRepresentationSchema = z.object({
  schemaVersion: z.literal("1.0.0"),
  projectId: z.string().min(1),
  analysisMeta: z.object({
    analyzedAt: z.string(),
    commitSha: z.string().optional(),
    frontendDir: z.string().min(1),
    installDir: z.string().min(1),
    detectedBy: z.enum(["deploy_config", "dependency", "html_root", "manual"]),
    candidates: z.array(WorkspaceCandidateSchema)
  }),
  framework: z.object({
    name: z.enum(["static-html", "vite-react", "nextjs-app"]),
    packageManager: z.enum(["static", "pnpm", "npm", "yarn"]),
    packageName: z.string().nullable(),
    publicDir: z.string().min(1)
  }),
  envRequirements: z.array(EnvRequirementSchema).default([]),
  assets: z.array(AssetDescriptorSchema),
  pages: z.array(PageNodeSchema)
});

export const TextPatchOperationSchema = z.object({
  opId: z.string().min(1),
  wpNodeId: z.string().min(1),
  elementId: z.string().min(1),
  type: z.literal("update_text"),
  filePath: z.string().min(1),
  tagName: z.string().min(1),
  segmentIndex: z.number().int().nonnegative().optional(),
  start: z.number().int().nonnegative(),
  end: z.number().int().nonnegative(),
  oldValue: z.string(),
  newValue: z.string()
});

export const ImagePatchOperationSchema = z.object({
  opId: z.string().min(1),
  wpNodeId: z.string().min(1),
  elementId: z.string().min(1),
  type: z.literal("replace_image"),
  filePath: z.string().min(1),
  tagName: z.string().min(1),
  srcStart: z.number().int().nonnegative(),
  srcEnd: z.number().int().nonnegative(),
  oldSrc: z.string(),
  newSrc: z.string(),
  altStart: z.number().int().nonnegative().optional(),
  altEnd: z.number().int().nonnegative().optional(),
  altInsertOffset: z.number().int().nonnegative().optional(),
  oldAlt: z.string().optional(),
  newAlt: z.string().optional(),
  localUploadId: z.string().min(1),
  targetRepoAssetPath: z.string().min(1)
});

export const PatchOperationSchema = z.discriminatedUnion("type", [
  TextPatchOperationSchema,
  ImagePatchOperationSchema
]);

export type LineEnding = z.infer<typeof LineEndingSchema>;
export type QuoteStyle = z.infer<typeof QuoteStyleSchema>;
export type AttributeSpan = z.infer<typeof AttributeSpanSchema>;
export type SourceBinding = z.infer<typeof SourceBindingSchema>;
export type ImageValue = z.infer<typeof ImageValueSchema>;
export type EditableElement = z.infer<typeof EditableElementSchema>;
export type SectionNode = z.infer<typeof SectionNodeSchema>;
export type PageNode = z.infer<typeof PageNodeSchema>;
export type AssetDescriptor = z.infer<typeof AssetDescriptorSchema>;
export type WorkspaceCandidate = z.infer<typeof WorkspaceCandidateSchema>;
export type EnvRequirement = z.infer<typeof EnvRequirementSchema>;
export type WebsiteProjectRepresentation = z.infer<typeof WebsiteProjectRepresentationSchema>;
export type TextPatchOperation = z.infer<typeof TextPatchOperationSchema>;
export type ImagePatchOperation = z.infer<typeof ImagePatchOperationSchema>;
export type WprPatchOperation = z.infer<typeof PatchOperationSchema>;
