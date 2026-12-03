import fs from "node:fs";
import { z } from "zod";

export type FilePermissionState = "EDITABLE" | "LOCKED" | "HIDDEN";

export const PolicyRuntimeSchema = z.object({
  dockerfilePath: z.string().default("Dockerfile"),
  baseImage: z.string().default("node:22-alpine"),
  containerPort: z.number().int().min(1).max(65535).default(3000),
  installCommand: z.string().default("npm install"),
  devCommand: z.string().default("npm run dev"),
  buildCheckCommand: z.string().default("npm run build"),
  healthcheckPath: z.string().default("/"),
  dockerNetwork: z.string().optional().default(""),
  envPassthroughAllowlist: z.array(z.string()).default([]),
});

export const PolicyPermissionsSchema = z.object({
  editableGlobs: z.array(z.string().min(1)).min(1),
  lockedGlobs: z.array(z.string().min(1)).default([]),
  hiddenFromReadGlobs: z
    .array(z.string().min(1))
    .default([".env*", "**/*.pem", "**/*.key", ".git/**"]),
  allowCreateFiles: z.boolean().default(true),
  allowDeleteFiles: z.boolean().default(false),
  maxFileSizeBytes: z.number().int().positive().default(200_000),
  maxChangedFilesPerRun: z.number().int().positive().default(10),
});

export const PolicyGitSchema = z.object({
  baseBranch: z.string().default("main"),
  branchPrefix: z.string().default("custom/"),
  requireBuildPassBeforeCheckpoint: z.boolean().default(true),
});

export const PolicyManifestSchema = z.object({
  version: z.literal("1.0"),
  projectId: z.string().min(1),
  name: z.string().min(1),
  runtime: PolicyRuntimeSchema,
  permissions: PolicyPermissionsSchema,
  git: PolicyGitSchema.default({}),
});

export type PolicyRuntime = z.infer<typeof PolicyRuntimeSchema>;
export type PolicyPermissions = z.infer<typeof PolicyPermissionsSchema>;
export type PolicyGit = z.infer<typeof PolicyGitSchema>;
export type PolicyManifest = z.infer<typeof PolicyManifestSchema>;

export function loadPolicyManifest(policyFilePath: string): PolicyManifest {
  const rawText = fs.readFileSync(policyFilePath, "utf8");
  const parsedJson = JSON.parse(rawText) as unknown;
  return PolicyManifestSchema.parse(parsedJson);
}
