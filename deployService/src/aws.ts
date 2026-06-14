import 'dotenv/config';
import { S3 } from 'aws-sdk';
import fs from 'fs';
import path from 'path';

const accessKeyId = process.env.ACCESS;
const secretAccessKey = process.env.SECRET;
const rawEndpoint = process.env.ENDPOINT;
const bucket = process.env.BUCKET || 'outpost';

if (!accessKeyId || !secretAccessKey || !rawEndpoint) {
  throw new Error('Missing required environment variables');
}

const isDocker = fs.existsSync('/.dockerenv') || process.env.IS_DOCKER === 'true';
const endpoint = isDocker
  ? rawEndpoint
      .replace('127.0.0.1', 'host.docker.internal')
      .replace('localhost', 'host.docker.internal')
  : rawEndpoint;

const s3 = new S3({
  accessKeyId,
  secretAccessKey,
  endpoint,
  s3ForcePathStyle: true,
  signatureVersion: 'v4',
});

let bucketEnsured = false;
export const ensureBucket = async () => {
  if (bucketEnsured) return;
  try {
    await s3.headBucket({ Bucket: bucket }).promise();
    bucketEnsured = true;
  } catch (err: any) {
    if (err.statusCode === 404 || err.code === 'NotFound' || err.code === 'NoSuchBucket') {
      try {
        console.log(`Bucket "${bucket}" does not exist. Creating it...`);
        await s3.createBucket({ Bucket: bucket }).promise();
        bucketEnsured = true;
        console.log(`Bucket "${bucket}" created successfully.`);
      } catch (createErr) {
        console.warn(`Could not auto-create bucket "${bucket}":`, createErr);
      }
    } else {
      console.warn(`headBucket check returned: ${err.message || err.code}`);
    }
  }
};

export async function downloadS3Folder(prefix: string) {
  const normalizedPrefix = prefix.replace(/\\/g, '/');
  let continuationToken: string | undefined = undefined;
  const contents: S3.ObjectList = [];

  do {
    const params: S3.ListObjectsV2Request = {
      Bucket: bucket,
      Prefix: normalizedPrefix,
    };
    if (continuationToken) {
      params.ContinuationToken = continuationToken;
    }

    const res = await s3.listObjectsV2(params).promise();

    if (res.Contents) {
      contents.push(...res.Contents);
    }
    continuationToken = res.IsTruncated ? res.NextContinuationToken : undefined;
  } while (continuationToken);

  const allPromises = contents.map(async ({ Key }) => {
    return new Promise<void>((resolve, reject) => {
      if (!Key || Key.endsWith('/')) {
        resolve();
        return;
      }
      const finalOutputPath = path.join(__dirname, Key);
      const dirName = path.dirname(finalOutputPath);
      if (!fs.existsSync(dirName)) {
        fs.mkdirSync(dirName, { recursive: true });
      }

      const outputFile = fs.createWriteStream(finalOutputPath);
      const readStream = s3
        .getObject({
          Bucket: bucket,
          Key,
        })
        .createReadStream();

      readStream.on('error', (err) => {
        console.error(`S3 download stream error for ${Key}:`, err);
        outputFile.close();
        reject(err);
      });

      outputFile.on('error', (err) => {
        console.error(`Write stream error for ${finalOutputPath}:`, err);
        outputFile.close();
        reject(err);
      });

      outputFile.on('finish', () => {
        resolve();
      });

      readStream.pipe(outputFile);
    });
  });

  console.log(`Downloading ${contents.length} file(s) for ${prefix}...`);
  await Promise.all(allPromises);
  console.log(`Downloaded all files for ${prefix}`);
}

function findDistFolder(baseDir: string): string {
  // 1. Direct standard candidates (prefer directories containing index.html)
  const standardCandidates = [
    path.join(baseDir, 'dist'),
    path.join(baseDir, 'build'),
    path.join(baseDir, 'out'),
    // Common monorepo frontend app candidates
    path.join(baseDir, 'apps/web/dist'),
    path.join(baseDir, 'apps/web/build'),
    path.join(baseDir, 'apps/frontend/dist'),
    path.join(baseDir, 'apps/frontend/build'),
    path.join(baseDir, 'web/dist'),
    path.join(baseDir, 'web/build'),
    path.join(baseDir, 'frontend/dist'),
    path.join(baseDir, 'frontend/build'),
    path.join(baseDir, 'client/dist'),
    path.join(baseDir, 'client/build'),
  ];

  for (const candidate of standardCandidates) {
    if (fs.existsSync(candidate) && fs.existsSync(path.join(candidate, 'index.html'))) {
      return candidate;
    }
  }

  // 2. Search dynamically for any dist/build/out directory containing index.html
  function searchForDist(dir: string, depth = 0): string | null {
    if (depth > 3 || !fs.existsSync(dir)) return null;
    try {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isDirectory()) {
          if (entry.name === 'node_modules' || entry.name === '.git') continue;
          const subPath = path.join(dir, entry.name);
          if (['dist', 'build', 'out'].includes(entry.name)) {
            if (fs.existsSync(path.join(subPath, 'index.html'))) {
              return subPath;
            }
          }
          const found = searchForDist(subPath, depth + 1);
          if (found) return found;
        }
      }
    } catch {
      return null;
    }
    return null;
  }

  const discovered = searchForDist(baseDir);
  if (discovered) return discovered;

  // 3. Any standard candidate that exists even without index.html
  for (const candidate of standardCandidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  // 4. Fallback to base directory
  return baseDir;
}

export async function copyFinalDist(id: string) {
  const baseDir = path.join(__dirname, `output/${id}`);
  const folderPath = findDistFolder(baseDir);
  console.log(`Copying production build artifacts from: ${folderPath}`);

  const allFiles = getAllFiles(folderPath);

  const uploadPromises = allFiles.map(async (file) => {
    const relativePath = path.relative(folderPath, file).replace(/\\/g, '/');
    await uploadFile(`dist/${id}/${relativePath}`, file);
  });

  await Promise.all(uploadPromises);
}

export async function copyStaticFiles(id: string) {
  const folderPath = path.join(__dirname, `output/${id}`);
  const allFiles = getAllFiles(folderPath);

  const uploadPromises = allFiles.map(async (file) => {
    const relativePath = path.relative(folderPath, file).replace(/\\/g, '/');
    await uploadFile(`dist/${id}/${relativePath}`, file);
  });

  await Promise.all(uploadPromises);
}

const getAllFiles = (folderPath: string): string[] => {
  let response: string[] = [];
  if (!fs.existsSync(folderPath)) return response;

  const allFilesAndFolders = fs.readdirSync(folderPath);
  allFilesAndFolders.forEach((file: string) => {
    if (file === 'node_modules' || file === '.git') return;
    const fullFilePath = path.join(folderPath, file);
    if (fs.statSync(fullFilePath).isDirectory()) {
      response = response.concat(getAllFiles(fullFilePath));
    } else {
      response.push(fullFilePath);
    }
  });
  return response;
};

const uploadFile = async (fileName: string, localFilePath: string) => {
  await ensureBucket();
  const fileContent = fs.readFileSync(localFilePath);
  const normalizedKey = fileName.replace(/\\/g, '/');
  const response = await s3
    .upload({
      Body: fileContent,
      Bucket: bucket,
      Key: normalizedKey,
    })
    .promise();
  console.log(`Uploaded ${normalizedKey}`);
  return response;
};
