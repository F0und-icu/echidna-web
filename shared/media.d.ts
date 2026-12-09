/** A durable native Artifact reference. Binary payloads never enter the transcript. */
export interface MediaReference {
  artifact_id: string;
  media_type: string;
  size_bytes: number;
  blob_id: string;
  name: string | null;
}
