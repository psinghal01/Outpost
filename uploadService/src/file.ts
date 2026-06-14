import fs from 'fs';
import path from 'path';

export const getAllFiles = (folderPath: string): string[] => {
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
