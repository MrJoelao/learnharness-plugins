export interface LocalFileHandle {
  name: string;
  getFile(): Promise<File>;
  isSameEntry?(other: LocalFileHandle): Promise<boolean>;
  queryPermission?(options: { mode: "read" | "readwrite" }): Promise<string>;
  requestPermission?(options: { mode: "read" | "readwrite" }): Promise<string>;
  createWritable(): Promise<{
    write(data: string): Promise<void>;
    close(): Promise<void>;
    abort?(): Promise<void>;
  }>;
}
