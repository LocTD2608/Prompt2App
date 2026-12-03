import fs from "node:fs";
import path from "node:path";
import { loadPolicyManifest } from "./policy/schema";
import type { ProjectDescriptor } from "./types";

export function discoverProjects(): ProjectDescriptor[] {
  const projects: ProjectDescriptor[] = [];
  const seenIds = new Set<string>();

  const tryRegister = (baseRepoPath: string, policyFilePath: string, isSample: boolean) => {
    const resolvedBase = path.resolve(baseRepoPath);
    const resolvedPolicy = path.resolve(policyFilePath);
    if (!fs.existsSync(resolvedBase) || !fs.existsSync(resolvedPolicy)) {
      return;
    }

    try {
      const policy = loadPolicyManifest(resolvedPolicy);
      if (seenIds.has(policy.projectId)) return;
      seenIds.add(policy.projectId);
      projects.push({
        projectId: policy.projectId,
        name: policy.name,
        baseRepoPath: resolvedBase,
        policyFilePath: resolvedPolicy,
        policy,
        isSample,
      });
    } catch (err) {
      console.error(`Invalid policy manifest at ${resolvedPolicy}:`, err);
    }
  };

  // 1. Primary configured Enterprise Base Code via .env
  const envBaseRepo = process.env.BASE_REPO_PATH?.trim();
  if (envBaseRepo) {
    const envPolicyPath =
      process.env.POLICY_FILE_PATH?.trim() ||
      path.join(envBaseRepo, "prompt2app.policy.json");
    tryRegister(envBaseRepo, envPolicyPath, false);
  }

  // 2. Built-in local sample-base-app for immediate local testing (hidden when HIDE_SAMPLE_PROJECT=true)
  if (process.env.HIDE_SAMPLE_PROJECT?.trim().toLowerCase() !== "true") {
    const sampleBaseRepo = path.resolve(process.cwd(), "sample-base-app");
    const samplePolicyPath = path.join(sampleBaseRepo, "prompt2app.policy.json");
    tryRegister(sampleBaseRepo, samplePolicyPath, true);
  }

  return projects;
}

export function findProjectById(projectId: string): ProjectDescriptor | null {
  const projects = discoverProjects();
  return projects.find((p) => p.projectId === projectId) ?? null;
}
