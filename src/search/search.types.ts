export interface SearchEntry {
  path: string;
  pathLower: string;
  name: string;
  normalizedName: string;
  parentPath: string;
  type: "file" | "folder";
}
