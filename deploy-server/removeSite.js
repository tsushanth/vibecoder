// Takes every stored file of one site out of storage. Fails loudly: a listing or removal error throws, so a removal that did not
// happen is never answered as done.
const PAGE = 1000;   // the most storage lists at once
const BATCH = 100;   // the most it removes at once
const SITE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/;

async function listFiles(bucket, folder) {
  const files = [];
  for (let offset = 0; ; offset += PAGE) {
    const { data, error } = await bucket.list(folder, { limit: PAGE, offset });
    if (error) throw new Error(`Listing failed: ${error.message}`);
    for (const item of data || []) {
      const full = `${folder}/${item.name}`;
      if (item.metadata == null) files.push(...(await listFiles(bucket, full))); // a folder
      else files.push(full);
    }
    if ((data || []).length < PAGE) return files;
  }
}

/** Resolves the number of files removed (0 when the site has none). `bucket` is a storage bucket client. */
export async function removeSiteFiles(bucket, subdomain) {
  // An empty or path-like name would list more than one site.
  if (!SITE.test(subdomain || "")) throw new Error("Invalid site name");
  // Everything is listed before anything is removed, so paging is not shifted under our feet.
  const files = await listFiles(bucket, subdomain);
  for (let i = 0; i < files.length; i += BATCH) {
    const { error } = await bucket.remove(files.slice(i, i + BATCH));
    if (error) throw new Error(`Removal failed: ${error.message}`);
  }
  return files.length;
}
