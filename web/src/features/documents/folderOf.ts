/** The folder of a path, with its separator, as the person typed it (C:\Docs\a.pdf → C:\Docs\). */
export const folderOf = (path: string) => {
  const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return cut >= 0 ? path.slice(0, cut + 1) : "";
};
