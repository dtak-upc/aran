package edu.upc.dtak.aran.app.web;

import org.jspecify.annotations.NullMarked;
import org.springframework.web.multipart.MultipartFile;

/** What the upload routes read off a multipart file part. */
@NullMarked
final class Uploads {

    private Uploads() {}

    /** The part's declared content type, or {@code application/octet-stream} when it declares none. */
    static String contentTypeOf(MultipartFile file) {
        String contentType = file.getContentType();
        return contentType == null || contentType.isBlank() ? "application/octet-stream" : contentType;
    }
}
