/**
 * TypeScript の DOM の型にまだ無い、File System Access API の部分（Chrome にはある）。
 * 実際にあるかは使う側で確かめる（showDirectoryPicker・FileSystemObserver は機能の有無を見てから呼ぶ）。
 */
interface FileSystemHandlePermissionDescriptor { mode?: 'read' | 'readwrite' }

interface FileSystemHandle {
    queryPermission(d?: FileSystemHandlePermissionDescriptor): Promise<PermissionState>;
    requestPermission(d?: FileSystemHandlePermissionDescriptor): Promise<PermissionState>;
}

interface DirectoryPickerOptions {
    id?: string;
    mode?: 'read' | 'readwrite';
    startIn?: 'desktop' | 'documents' | 'downloads' | FileSystemHandle;
}

interface Window {
    showDirectoryPicker?(options?: DirectoryPickerOptions): Promise<FileSystemDirectoryHandle>;
}

interface FileSystemChangeRecord { type: string; relativePathComponents: string[] }
declare class FileSystemObserver {
    constructor(cb: (records: FileSystemChangeRecord[], observer: FileSystemObserver) => void);
    observe(handle: FileSystemHandle, options?: { recursive?: boolean }): Promise<void>;
    disconnect(): void;
}
