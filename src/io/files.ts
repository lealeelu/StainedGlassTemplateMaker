import { parseProject, type SgProject } from './project';

export interface PickedFiles {
  obj: File;
  mtl?: File;
  project?: SgProject;
}

/** Reads every file from a drop, including files inside dropped folders. */
export async function filesFromDrop(dt: DataTransfer): Promise<File[]> {
  const entries = Array.from(dt.items)
    .map((item) => item.webkitGetAsEntry?.())
    .filter((e): e is FileSystemEntry => !!e);
  if (entries.length === 0) return Array.from(dt.files);
  const out: File[] = [];
  for (const entry of entries) await walk(entry, out);
  return out;
}

async function walk(entry: FileSystemEntry, out: File[]): Promise<void> {
  if (entry.isFile) {
    out.push(await new Promise<File>((res, rej) => (entry as FileSystemFileEntry).file(res, rej)));
  } else if (entry.isDirectory) {
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    // readEntries returns results in batches until it returns an empty list.
    for (;;) {
      const batch = await new Promise<FileSystemEntry[]>((res, rej) => reader.readEntries(res, rej));
      if (batch.length === 0) break;
      for (const child of batch) await walk(child, out);
    }
  }
}

const baseName = (f: File) => f.name.toLowerCase();

/**
 * Chooses the OBJ, MTL and project file from a set of dropped files.
 * A project file (.sg.json) decides which OBJ and MTL belong to it.
 */
export async function pickFiles(files: File[]): Promise<PickedFiles> {
  const projectFile = files.find((f) => baseName(f).endsWith('.sg.json'));
  let project: SgProject | undefined;
  if (projectFile) project = parseProject(await projectFile.text());

  const objs = files.filter((f) => baseName(f).endsWith('.obj'));
  const mtls = files.filter((f) => baseName(f).endsWith('.mtl'));

  let obj = project ? objs.find((f) => f.name === project.obj) : undefined;
  if (project && !obj) {
    throw new Error(`The project file expects "${project.obj}". Drop it together with the project file.`);
  }
  obj ??= objs[0];
  if (!obj) throw new Error('No .obj file found. Drop an .obj file, or the folder the Blender add-on exported.');

  let mtl: File | undefined;
  if (project?.mtl) mtl = mtls.find((f) => f.name === project.mtl);
  if (!mtl) {
    const stem = obj.name.replace(/\.obj$/i, '').toLowerCase();
    mtl = mtls.find((f) => baseName(f) === `${stem}.mtl`) ?? (mtls.length === 1 ? mtls[0] : undefined);
  }
  return { obj, mtl, project };
}
