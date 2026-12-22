export interface StoragePutInput {
  key: string;
  body: Uint8Array;
  contentType?: string;
  metadata?: Record<string, string>;
}

export interface StoredObject {
  provider: string;
  key: string;
  size: number;
  checksum: string;
  contentType: string | null;
}

export interface StoragePort {
  readonly name: string;
  put(input: StoragePutInput): Promise<StoredObject>;
  get(key: string): Promise<Uint8Array>;
  exists(key: string): Promise<boolean>;
  delete(key: string): Promise<void>;
  /** Short-lived URL handed to the browser only after an authorization check. */
  signedUrl(key: string, expiresInSeconds?: number): Promise<string>;
}
