/**
 * The largest file Aran accepts in one upload. It mirrors `spring.servlet.multipart.max-file-size`
 * (and `max-request-size`) in the backend's application.yml, where `MB` means 1024 × 1024 bytes;
 * change the two together. Checked before sending so a file over it is refused at once, instead of
 * after the whole transfer, with an answer that never names the limit.
 */
export const MAX_UPLOAD_BYTES = 200 * 1024 * 1024

/** What a refused upload says, whether the page or the server refused it. */
export const UPLOAD_TOO_LARGE =
  `This file is larger than ${MAX_UPLOAD_BYTES / (1024 * 1024)} MB, the most Aran accepts in one upload. ` +
  'A larger table can be imported from a database instead.'

export function tooLargeToUpload(file: Pick<File, 'size'>): boolean {
  return file.size > MAX_UPLOAD_BYTES
}
