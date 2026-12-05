import { promises as fs, createReadStream, createWriteStream } from "fs";
import os from "os";
import path from "path";
import { Readable } from "stream";
import { pipeline } from "stream/promises";
import type { Express } from "express";
import type {} from "multer";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import { ApiError } from "@/utils/api-error";
import { jobRepository } from "@/repositories/job.repository";
import { UPLOAD_ERRORS } from "@/constants/upload.constants";
import { ensureBucketExists, getS3Client, getS3Config } from "@/config/storage";

function buildObjectKey(userId: string, filename: string): string {
  return `uploads/${userId}/${filename}`;
}

async function getS3ObjectBody(key: string): Promise<Readable> {
  const client = getS3Client();
  const { bucket } = getS3Config();
  const response = await client.send(
    new GetObjectCommand({
      Bucket: bucket,
      Key: key,
    }),
  );

  if (!response.Body) {
    throw new ApiError(404, "File not found");
  }

  return response.Body as Readable;
}

const fileService = {
  async checkFile(file: Express.Multer.File) {
    if (!file) {
      throw new ApiError(400, UPLOAD_ERRORS.NO_FILE);
    }

    return {
      path: file.path,
      filename: file.filename,
      size: file.size,
      originalName: file.originalname,
    };
  },

  /**
   * Streams a Multer temp file to S3, removes the temp file, and returns the S3 object key.
   */
  async persistUploadedFile(
    file: Express.Multer.File,
    userId: string,
  ): Promise<string> {
    const key = buildObjectKey(userId, file.filename);
    const client = getS3Client();
    const { bucket } = getS3Config();

    try {
      await ensureBucketExists();
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: createReadStream(file.path),
          ContentLength: file.size,
          ContentType: file.mimetype || "application/octet-stream",
        }),
      );
      return key;
    } catch (error) {
      console.error(`[FILE SERVICE] Failed to upload ${key} to S3:`, error);
      throw new ApiError(500, "File storage failed");
    } finally {
      await fs.unlink(file.path).catch(() => {});
    }
  },

  /**
   * Downloads the S3 object to a unique OS temp path for streaming/parsing by the worker,
   * returning the local temp path and a cleanup callback.
   */
  async prepareLocalFileForProcessing(
    key: string,
    jobId: string,
  ): Promise<{ localPath: string; cleanup: () => Promise<void> }> {
    const tempDir = path.join(os.tmpdir(), "sentinelx-jobs");
    await fs.mkdir(tempDir, { recursive: true });
    const safeName = path.basename(key) || "log.txt";
    const localPath = path.join(tempDir, `${jobId}-${safeName}`);

    try {
      const bodyStream = await getS3ObjectBody(key);
      await pipeline(bodyStream, createWriteStream(localPath));
    } catch (error) {
      await fs.unlink(localPath).catch(() => {});
      if (error instanceof ApiError) {
        throw error;
      }
      throw new ApiError(500, UPLOAD_ERRORS.FILE_READ_ERROR);
    }

    return {
      localPath,
      cleanup: async () => {
        await fs.unlink(localPath).catch(() => {});
      },
    };
  },

  async getFilePath(jobId: string): Promise<string> {
    const job = await jobRepository.getJobById(jobId);

    if (!job) {
      throw new ApiError(404, "Job not found");
    }

    return job.file_path;
  },

  async deleteFile(key: string): Promise<void> {
    try {
      const client = getS3Client();
      const { bucket } = getS3Config();
      await client.send(
        new DeleteObjectCommand({
          Bucket: bucket,
          Key: key,
        }),
      );
    } catch {
      throw new ApiError(404, UPLOAD_ERRORS.FILE_DELETE_ERROR);
    }
  },

  async fileExists(key: string): Promise<boolean> {
    try {
      const client = getS3Client();
      const { bucket } = getS3Config();
      await client.send(
        new HeadObjectCommand({
          Bucket: bucket,
          Key: key,
        }),
      );
      return true;
    } catch {
      return false;
    }
  },

  async readFile(key: string): Promise<string> {
    try {
      const client = getS3Client();
      const { bucket } = getS3Config();
      const response = await client.send(
        new GetObjectCommand({
          Bucket: bucket,
          Key: key,
        }),
      );
      if (!response.Body) {
        throw new Error("Empty S3 response body");
      }
      return await response.Body.transformToString("utf-8");
    } catch {
      throw new ApiError(500, UPLOAD_ERRORS.FILE_READ_ERROR);
    }
  },

  async getFileSize(key: string): Promise<number> {
    try {
      const client = getS3Client();
      const { bucket } = getS3Config();
      const head = await client.send(
        new HeadObjectCommand({
          Bucket: bucket,
          Key: key,
        }),
      );
      return head.ContentLength ?? 0;
    } catch {
      throw new ApiError(500, "Failed to get file size");
    }
  },

  async downloadFile(key: string): Promise<NodeJS.ReadableStream> {
    try {
      return await getS3ObjectBody(key);
    } catch (error: any) {
      if (error instanceof ApiError) {
        throw error;
      }
      if (error?.$metadata?.httpStatusCode === 404 || error?.name === "NoSuchKey") {
        throw new ApiError(404, "File not found");
      }
      throw new ApiError(500, "Failed to download file");
    }
  },
};

export { fileService };
