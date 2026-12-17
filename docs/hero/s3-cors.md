# Hero Shots: S3 CORS configuration (prepared, not applied)

Why it is needed: the browser uploads the badged final straight to the private bucket with a server-signed PUT link, and reads saved drafts and finals back with signed GET links when a purchase is recovered. Those calls come from the SSP page, so the bucket must answer the browser's CORS preflight.

`s3-cors.json` allows only:
- Origin: `https://smartstagepro.com` only. Checked against the live deployment: Netlify's primary site URL is `https://smartstagepro.com`, and `netlify.toml` force-redirects (301) both `www.smartstagepro.com` and `smart-stage-pro.netlify.app` to it, so the app never runs from those hosts and they need no CORS access. Deploy previews and branch URLs are excluded on purpose.
- Methods: `PUT` (signed upload), `GET` and `HEAD` (signed read).
- Request header: `Content-Type` only. Exposed header: `ETag`.

Private storage is unchanged: CORS does not make any object public. Every object under `hero-drafts/` and `hero-finals/` still needs a signed link, the bucket's Block Public Access settings are untouched, and no bucket policy is edited.

## Before applying: merge, do not replace
`put-bucket-cors` replaces the bucket's entire CORS configuration. The bucket already serves existing browser uploads (staging uploads and other presigned PUTs), so first read what is there:

    aws s3api get-bucket-cors --bucket "$S3_BUCKET_NAME" --region us-east-2 > cors-before.json

Keep every existing rule. Add the `ssp-hero-browser-access` rule from `s3-cors.json` to the same `CORSRules` array (skip it if an existing rule already covers the same origins with PUT, GET, HEAD and the Content-Type header). Save the merged file as `cors-merged.json`.

## Apply (only when you authorize it)

    aws s3api put-bucket-cors --bucket "$S3_BUCKET_NAME" --region us-east-2 --cors-configuration file://cors-merged.json

## Verify

    aws s3api get-bucket-cors --bucket "$S3_BUCKET_NAME" --region us-east-2
    # preflight from an approved origin: expect 200 with Access-Control-Allow-Origin
    curl -si -X OPTIONS "<a signed hero-finals PUT link>" -H "Origin: https://smartstagepro.com" -H "Access-Control-Request-Method: PUT" -H "Access-Control-Request-Headers: content-type" | head -12
    # preflight from any other origin: expect 403, no Access-Control-Allow-Origin
    curl -si -X OPTIONS "<same link>" -H "Origin: https://example.com" -H "Access-Control-Request-Method: PUT" | head -6
    # privacy: an unsigned read of a hero object must still be refused (403)
    curl -s -o /dev/null -w "%{http_code}\n" "https://$S3_BUCKET_NAME.s3.us-east-2.amazonaws.com/hero-finals/x"

## Roll back
Re-apply `cors-before.json` with the same `put-bucket-cors` command.
