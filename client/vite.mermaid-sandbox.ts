import { resolve } from 'node:path';
import { build, type Plugin } from 'vite';

const virtualModuleId = 'virtual:horizon-mermaid-sandbox';
const resolvedVirtualModuleId = `\0${virtualModuleId}`;
const clientRoot = resolve(process.cwd());
const rendererEntry = resolve(clientRoot, 'src/note/attachments/preview/mermaidSandboxEntry.ts');

interface OutputChunk {
  type: 'chunk';
  code: string;
  isEntry: boolean;
  fileName: string;
  imports: string[];
  dynamicImports: string[];
}

export function isSelfContainedRendererChunk(chunk: OutputChunk): boolean {
  // Rolldown can report an inlined IIFE as its own dynamic target; runtime isolation is
  // enforced by the sandbox CSP and browser network/navigation proof, not source-text scans.
  return (
    chunk.isEntry &&
    chunk.fileName.length > 0 &&
    chunk.imports.length === 0 &&
    chunk.dynamicImports.every((importedFile) => importedFile === chunk.fileName)
  );
}

interface BuildOutput {
  output: unknown[];
}

function isBuildOutput(value: unknown): value is BuildOutput {
  return (
    typeof value === 'object' && value !== null && 'output' in value && Array.isArray(value.output)
  );
}

function isOutputChunk(value: unknown): value is OutputChunk {
  if (typeof value !== 'object' || value === null || !('type' in value)) return false;
  const candidate = value as Partial<OutputChunk>;
  return (
    candidate.type === 'chunk' &&
    typeof candidate.code === 'string' &&
    typeof candidate.isEntry === 'boolean' &&
    typeof candidate.fileName === 'string' &&
    Array.isArray(candidate.imports) &&
    Array.isArray(candidate.dynamicImports)
  );
}

let rendererBundlePromise: Promise<string> | undefined;

async function buildRendererBundle(): Promise<string> {
  const result = await build({
    configFile: false,
    root: clientRoot,
    logLevel: 'silent',
    build: {
      write: false,
      sourcemap: false,
      minify: 'oxc',
      lib: {
        entry: rendererEntry,
        name: 'HorizonMermaidSandboxRuntime',
        formats: ['iife'],
        fileName: 'mermaid-sandbox',
      },
      rolldownOptions: {
        external: [],
        output: {
          codeSplitting: false,
        },
      },
    },
  });

  const results: unknown[] = Array.isArray(result) ? result : [result];
  const outputs: BuildOutput[] = [];
  for (const item of results) {
    if (!isBuildOutput(item)) {
      throw new Error('The Mermaid sandbox build did not return in-memory output.');
    }
    outputs.push(item);
  }
  if (outputs.length === 0) {
    throw new Error('The Mermaid sandbox build did not return in-memory output.');
  }

  const outputItems = outputs.flatMap((output) => output.output);
  if (outputItems.length !== 1) {
    throw new Error('The Mermaid sandbox must build as one self-contained JavaScript chunk.');
  }

  const chunk = outputItems[0];
  if (!isOutputChunk(chunk)) {
    throw new Error('The Mermaid sandbox build did not produce a JavaScript chunk.');
  }
  if (!isSelfContainedRendererChunk(chunk)) {
    throw new Error('The Mermaid sandbox build output is not a self-contained entry chunk.');
  }
  return chunk.code;
}

async function getRendererBundle(): Promise<string> {
  const currentBuild = (rendererBundlePromise ??= buildRendererBundle());
  try {
    return await currentBuild;
  } catch (error) {
    if (rendererBundlePromise === currentBuild) rendererBundlePromise = undefined;
    throw error;
  }
}

export function mermaidSandboxPlugin(): Plugin {
  return {
    name: 'horizon-mermaid-sandbox',
    resolveId(id) {
      if (id === virtualModuleId) return resolvedVirtualModuleId;
      return null;
    },
    async load(id) {
      if (id !== resolvedVirtualModuleId) return null;
      const bundle = await getRendererBundle();
      return `export const rendererBundle = ${JSON.stringify(bundle)};`;
    },
  };
}
