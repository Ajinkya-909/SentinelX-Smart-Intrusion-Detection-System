import {
  CreateBucketCommand,
  HeadBucketCommand,
  S3Client,
} from "@aws-sdk/client-s3";

export interface S3StorageConfig {
  bucket: string;
  region: string;
  endpoint?: string;
  forcePathStyle: boolean;
  accessKeyId: string;
  secretAccessKey: string;
}

export function getS3Config(): S3StorageConfig {
  const bucket = process.env.S3_BUCKET?.trim();
  const accessKeyId = process.env.S3_ACCESS_KEY_ID?.trim();
  const secretAccessKey = process.env.S3_SECRET_ACCESS_KEY?.trim();

  if (!bucket || !accessKeyId || !secretAccessKey) {
    throw new Error(
      "S3 storage configuration is incomplete. Set S3_BUCKET, S3_ACCESS_KEY_ID, and S3_SECRET_ACCESS_KEY.",
    );
  }

  const endpoint = process.env.S3_ENDPOINT?.trim();

  return {
    bucket,
    region: process.env.S3_REGION?.trim() || "us-east-1",
    ...(endpoint ? { endpoint } : {}),
    forcePathStyle: process.env.S3_FORCE_PATH_STYLE === "true",
    accessKeyId,
    secretAccessKey,
  };
}

let cachedS3Client: S3Client | null = null;
let bucketEnsured = false;

export function getS3Client(): S3Client {
  if (cachedS3Client) {
    return cachedS3Client;
  }

  const cfg = getS3Config();

  cachedS3Client = new S3Client({
    region: cfg.region,
    ...(cfg.endpoint ? { endpoint: cfg.endpoint } : {}),
    forcePathStyle: cfg.forcePathStyle,
    credentials: {
      accessKeyId: cfg.accessKeyId,
      secretAccessKey: cfg.secretAccessKey,
    },
  });

  return cachedS3Client;
}

export async function ensureBucketExists(): Promise<void> {
  if (bucketEnsured) {
    return;
  }

  const client = getS3Client();
  const { bucket } = getS3Config();

  try {
    await client.send(new HeadBucketCommand({ Bucket: bucket }));
    bucketEnsured = true;
  } catch (error: any) {
    const status = error?.$metadata?.httpStatusCode;
    if (status === 404 || error?.name === "NotFound" || error?.name === "NoSuchBucket") {
      await client.send(new CreateBucketCommand({ Bucket: bucket }));
      bucketEnsured = true;
      return;
    }
    throw error;
  }
}
