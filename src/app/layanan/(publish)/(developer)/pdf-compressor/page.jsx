"use client";

import { useRef, useState } from "react";
import JSZip from "jszip";

const DEFAULT_SETTINGS = {
   quality: 75,
   maxWidth: 1600,
};

// ponytail: batasi skala render 3x agar canvas tidak meledak; naikkan bila butuh DPI lebih tinggi.
const MAX_RENDER_SCALE = 3;

const formatBytes = (bytes) => {
   if (!Number.isFinite(bytes) || bytes < 0) return "-";
   if (bytes === 0) return "0 B";
   const units = ["B", "KB", "MB", "GB"];
   const index = Math.min(
      Math.floor(Math.log(bytes) / Math.log(1024)),
      units.length - 1,
   );
   const value = bytes / 1024 ** index;
   return `${value.toFixed(value >= 10 ? 0 : 2)} ${units[index]}`;
};

const getBaseName = (name = "document") => name.replace(/\.[^.]+$/, "");

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

const parsePositiveInteger = (value) => {
   const number = Number.parseInt(value, 10);
   return Number.isFinite(number) && number > 0 ? number : 0;
};

const normalizeSettings = (settings = DEFAULT_SETTINGS) => ({
   quality: clamp(Number(settings.quality) || DEFAULT_SETTINGS.quality, 10, 100),
   maxWidth: parsePositiveInteger(settings.maxWidth),
});

const isPdfFile = (file) =>
   /^application\/pdf$/i.test(file?.type || "") || /\.pdf$/i.test(file?.name || "");

let pdfjsPromise = null;

const loadPdfJs = () => {
   if (!pdfjsPromise) {
      pdfjsPromise = import("pdfjs-dist").then((module) => {
         const lib = module.default || module;
         // Worker statis dari pdfjs-dist; salin ulang bila versi pdfjs-dist di-upgrade.
         lib.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";
         return lib;
      });
   }
   return pdfjsPromise;
};

const renderPageToJpeg = async (page, settings) => {
   const viewport = page.getViewport({ scale: 1 });
   const scale =
      settings.maxWidth > 0
         ? Math.min(
              MAX_RENDER_SCALE,
              settings.maxWidth / Math.max(1, viewport.width),
           )
         : 1;
   const renderViewport = page.getViewport({ scale });

   const canvas = document.createElement("canvas");
   canvas.width = Math.max(1, Math.round(renderViewport.width));
   canvas.height = Math.max(1, Math.round(renderViewport.height));

   const ctx = canvas.getContext("2d");
   if (!ctx) throw new Error("Canvas tidak tersedia di browser ini.");

   await page.render({
      canvasContext: ctx,
      viewport: renderViewport,
      background: "#ffffff",
   }).promise;

   const blob = await new Promise((resolve, reject) => {
      canvas.toBlob(
         (result) =>
            result
               ? resolve(result)
               : reject(new Error("Gagal merender halaman PDF.")),
         "image/jpeg",
         settings.quality / 100,
      );
   });

   return { blob, width: viewport.width, height: viewport.height };
};

const compressPdfFile = async (file, settings) => {
   const normalizedSettings = normalizeSettings(settings);
   const [pdfjsLib, { PDFDocument }] = await Promise.all([
      loadPdfJs(),
      import("pdf-lib"),
   ]);

   const pdf = await pdfjsLib.getDocument({ data: await file.arrayBuffer() })
      .promise;
   const output = await PDFDocument.create();

   // ponytail: halaman diproses berurutan; naikkan ke pool paralel bila batch besar & device kuat.
   for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const rendered = await renderPageToJpeg(page, normalizedSettings);
      const jpeg = await output.embedJpg(
         new Uint8Array(await rendered.blob.arrayBuffer()),
      );
      const outputPage = output.addPage([rendered.width, rendered.height]);
      outputPage.drawImage(jpeg, {
         x: 0,
         y: 0,
         width: rendered.width,
         height: rendered.height,
      });
   }

   const bytes = await output.save({ useObjectStreams: true });
   return {
      blob: new Blob([bytes], { type: "application/pdf" }),
      pageCount: pdf.numPages,
   };
};

export default function PdfCompressorPage() {
   const [files, setFiles] = useState([]);
   const [settings, setSettings] = useState(DEFAULT_SETTINGS);
   const [isDragging, setIsDragging] = useState(false);
   const [isCompressing, setIsCompressing] = useState(false);
   const [progress, setProgress] = useState("");
   const [error, setError] = useState("");
   const [results, setResults] = useState([]);
   const [previewItem, setPreviewItem] = useState(null);

   const fileInputRef = useRef(null);
   const dialogRef = useRef(null);
   const dragDepthRef = useRef(0);
   const originalUrlsRef = useRef([]);
   const resultUrlsRef = useRef([]);

   const doneResults = results.filter((item) => item.status === "done");

   const openPreview = (item) => {
      setPreviewItem(item);
      if (!dialogRef.current?.open) dialogRef.current?.showModal();
   };

   const closePreview = () => {
      dialogRef.current?.close();
      setPreviewItem(null);
   };

   const clearOriginalUrls = () => {
      originalUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
      originalUrlsRef.current = [];
   };

   const clearResultUrls = () => {
      resultUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
      resultUrlsRef.current = [];
   };

   const onPickFiles = (selectedFiles) => {
      const validFiles = Array.from(selectedFiles || []).filter(isPdfFile);
      setError("");

      if (validFiles.length === 0) {
         setError("File harus berupa PDF.");
         return;
      }

      closePreview();
      clearOriginalUrls();
      clearResultUrls();
      setResults([]);
      setFiles(
         validFiles.map((file) => {
            const previewUrl = URL.createObjectURL(file);
            originalUrlsRef.current.push(previewUrl);
            return { id: crypto.randomUUID(), file, previewUrl };
         }),
      );
   };

   const handleFileInputChange = (event) => {
      onPickFiles(event.target.files);
      event.target.value = "";
   };

   const handleDragEnter = (event) => {
      event.preventDefault();
      dragDepthRef.current += 1;
      setIsDragging(true);
   };

   const handleDragLeave = (event) => {
      event.preventDefault();
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) setIsDragging(false);
   };

   const handleDrop = (event) => {
      event.preventDefault();
      dragDepthRef.current = 0;
      setIsDragging(false);
      onPickFiles(event.dataTransfer.files);
   };

   const handleCompress = async () => {
      if (files.length === 0) {
         setError("Pilih file PDF dulu.");
         return;
      }

      setIsCompressing(true);
      setError("");
      closePreview();
      clearResultUrls();
      setResults(
         files.map((item) => ({
            id: item.id,
            sourceName: item.file.name,
            originalSize: item.file.size,
            status: "pending",
         })),
      );

      const output = [];

      try {
         for (let index = 0; index < files.length; index += 1) {
            const item = files[index];
            setProgress(`Mengompres ${index + 1}/${files.length}: ${item.file.name}`);

            try {
               const compressed = await compressPdfFile(item.file, settings);
               const previewUrl = URL.createObjectURL(compressed.blob);
               resultUrlsRef.current.push(previewUrl);

               output[index] = {
                  id: item.id,
                  sourceName: item.file.name,
                  status: "done",
                  blob: compressed.blob,
                  fileName: `${getBaseName(item.file.name)}-compressed.pdf`,
                  previewUrl,
                  originalPreviewUrl: item.previewUrl,
                  originalSize: item.file.size,
                  compressedSize: compressed.blob.size,
                  pageCount: compressed.pageCount,
                  changePercent: Math.round(
                     (1 - compressed.blob.size / item.file.size) * 100,
                  ),
               };
            } catch (err) {
               output[index] = {
                  id: item.id,
                  sourceName: item.file.name,
                  originalSize: item.file.size,
                  status: "error",
                  error: err?.message || "Kompresi PDF gagal.",
               };
            }

            setResults([...output]);
         }

         const failed = output.filter((item) => item?.status === "error").length;
         if (failed > 0) setError(`${failed} PDF gagal dikompres.`);
      } finally {
         setIsCompressing(false);
         setProgress("");
      }
   };

   const triggerDownload = (blob, fileName) => {
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = fileName;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
   };

   const handleDownload = (item) => {
      if (item?.blob) triggerDownload(item.blob, item.fileName);
   };

   const handleDownloadAll = async () => {
      if (doneResults.length === 0) return;
      if (doneResults.length === 1) {
         handleDownload(doneResults[0]);
         return;
      }

      const zip = new JSZip();
      doneResults.forEach((item, index) => {
         zip.file(`${index + 1}-${item.fileName}`, item.blob);
      });
      const blob = await zip.generateAsync({ type: "blob" });
      triggerDownload(blob, "compressed-pdfs.zip");
   };

   const handleReset = () => {
      closePreview();
      clearOriginalUrls();
      clearResultUrls();
      setFiles([]);
      setResults([]);
      setError("");
      setProgress("");
      setSettings(DEFAULT_SETTINGS);
      setIsDragging(false);
      dragDepthRef.current = 0;
      if (fileInputRef.current) fileInputRef.current.value = "";
   };

   return (
      <div className="container mx-auto min-h-[83vh] px-3 md:px-0">
         <div className="py-5 text-center">
            <h1 className="text-xl font-semibold">PDF Compressor</h1>
            <p className="mt-1 text-xs text-slate-600">
               Kompres PDF 100% di browser Anda. Kami tidak menyimpan,
               mengunggah, atau melihat file Anda sama sekali — tidak ada file
               yang dikirim ke server, dan hasilnya langsung terunduh setelah
               selesai.
            </p>
         </div>

         <div className="mx-auto grid max-w-6xl gap-4 lg:grid-cols-[1.05fr_0.95fr]">
            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
               <div
                  onDragEnter={handleDragEnter}
                  onDragOver={(event) => event.preventDefault()}
                  onDragLeave={handleDragLeave}
                  onDrop={handleDrop}
                  className={`rounded-2xl border-2 border-dashed p-6 text-center transition ${
                     isDragging
                        ? "border-slate-900 bg-slate-50"
                        : "border-slate-300 bg-slate-50/60"
                  }`}
               >
                  <p className="text-sm font-semibold">Drop PDF di sini</p>
                  <p className="mt-1 text-xs text-slate-500">
                     Bisa pilih banyak file sekaligus. Semua file memakai
                     pengaturan yang sama.
                  </p>

                  <label className="mt-4 inline-flex cursor-pointer items-center gap-2 rounded-full bg-slate-900 px-4 py-2 text-sm font-medium text-white">
                     <input
                        ref={fileInputRef}
                        type="file"
                        accept="application/pdf,.pdf"
                        multiple
                        className="hidden"
                        onChange={handleFileInputChange}
                     />
                     Pilih PDF
                  </label>
               </div>

               <div className="mt-4 grid gap-3 sm:grid-cols-2">
                  <label className="block">
                     <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500">
                        Quality
                     </span>
                     <div className="flex items-center gap-3 rounded-xl border border-slate-300 px-3 py-2">
                        <input
                           type="range"
                           min="10"
                           max="100"
                           value={settings.quality}
                           onChange={(event) =>
                              setSettings((prev) => ({
                                 ...prev,
                                 quality: Number(event.target.value),
                              }))
                           }
                           className="w-full accent-slate-900"
                        />
                        <span className="w-10 text-right text-sm font-medium text-slate-700">
                           {settings.quality}
                        </span>
                     </div>
                  </label>

                  <label className="block">
                     <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500">
                        Max width per halaman
                     </span>
                     <input
                        type="number"
                        min="0"
                        placeholder="Kosongkan untuk ukuran asli"
                        value={settings.maxWidth}
                        onChange={(event) =>
                           setSettings((prev) => ({
                              ...prev,
                              maxWidth: event.target.value,
                           }))
                        }
                        className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm outline-hidden focus:border-slate-900"
                     />
                  </label>
               </div>

               <p className="mt-3 rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-800">
                  Teks dan vektor akan berubah jadi gambar, jadi tidak bisa
                  dipilih atau dicari lagi.
               </p>

               <div className="mt-5 flex flex-wrap gap-3">
                  <button
                     type="button"
                     onClick={handleCompress}
                     disabled={files.length === 0 || isCompressing}
                     className="rounded-full bg-linear-to-r from-slate-900 to-slate-700 px-5 py-2 text-sm font-medium text-white disabled:cursor-not-allowed disabled:opacity-60"
                  >
                     {isCompressing
                        ? `Mengompres ${doneResults.length}/${files.length}...`
                        : files.length > 1
                          ? `Compress ${files.length} PDFs`
                          : "Compress PDF"}
                  </button>
                  <button
                     type="button"
                     onClick={handleReset}
                     className="rounded-full border border-slate-300 px-5 py-2 text-sm font-medium text-slate-700"
                  >
                     Reset
                  </button>
               </div>

               {progress && (
                  <p className="mt-3 text-xs text-slate-500">{progress}</p>
               )}
               {error && <p className="mt-4 text-sm text-red-600">{error}</p>}

               {files.length > 0 && (
                  <div className="mt-5 rounded-2xl border border-slate-200 bg-slate-50 p-4">
                     <p className="text-sm font-semibold">
                        {files.length} file dipilih
                     </p>
                     <div className="mt-2 grid gap-1 text-sm text-slate-600">
                        {files.map((item) => (
                           <div
                              key={item.id}
                              className="flex items-center justify-between gap-3"
                           >
                              <span className="truncate">{item.file.name}</span>
                              <span className="shrink-0 text-xs text-slate-500">
                                 {formatBytes(item.file.size)}
                              </span>
                           </div>
                        ))}
                     </div>
                  </div>
               )}
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
               <div className="flex items-center justify-between gap-2">
                  <div>
                     <h2 className="text-base font-semibold">Hasil Kompresi</h2>
                     <p className="text-xs text-slate-500">
                        {doneResults.length} dari {files.length} PDF selesai.
                     </p>
                  </div>
                  {doneResults.length > 0 && (
                     <button
                        type="button"
                        onClick={handleDownloadAll}
                        className="rounded-full border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700"
                     >
                        {doneResults.length > 1 ? "Download ZIP" : "Download"}
                     </button>
                  )}
               </div>

               {files.length === 0 ? (
                  <div className="mt-4 flex min-h-64 items-center justify-center rounded-2xl bg-slate-50 px-6 py-16 text-center text-sm text-slate-500">
                     Hasil kompresi akan muncul di sini.
                  </div>
               ) : (
                  <div className="mt-4 grid gap-2">
                     {results.map((item) => (
                        <div
                           key={item.id}
                           className="rounded-xl border border-slate-200 p-3"
                        >
                           <div className="flex items-center gap-3">
                           <div className="min-w-0 flex-1">
                              <p className="truncate text-sm font-medium text-slate-800">
                                 {item.sourceName}
                              </p>
                              <p className="text-xs text-slate-500">
                                 {formatBytes(item.originalSize)}
                                 {item.status === "done" &&
                                    ` → ${formatBytes(item.compressedSize)} (${item.changePercent > 0 ? `-${item.changePercent}%` : item.changePercent < 0 ? `+${Math.abs(item.changePercent)}%` : "0%"}) · ${item.pageCount} halaman`}
                                 {item.status === "pending" &&
                                    (isCompressing
                                       ? " · diproses..."
                                       : " · belum diproses")}
                                 {item.status === "error" &&
                                    ` · ${item.error}`}
                              </p>
                           </div>

                           {item.status === "done" && (
                              <div className="flex shrink-0 items-center gap-2">
                                 <button
                                    type="button"
                                    onClick={() => openPreview(item)}
                                    className="rounded-full bg-slate-900 px-3 py-1.5 text-xs font-medium text-white"
                                 >
                                    Preview
                                 </button>
                                 <button
                                    type="button"
                                    onClick={() => handleDownload(item)}
                                    className="rounded-full border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700"
                                 >
                                    Download
                                 </button>
                              </div>
                           )}
                           </div>
                        </div>
                     ))}
                  </div>
               )}
            </div>
         </div>

         <dialog
            ref={dialogRef}
            onClose={() => setPreviewItem(null)}
            onClick={(event) => {
               if (event.target === event.currentTarget) closePreview();
            }}
            className="m-auto w-[min(1200px,95vw)] rounded-2xl border border-slate-200 bg-white p-0 text-slate-900 [&::backdrop]:bg-slate-900/60"
         >
            {previewItem && (
               <div>
                  <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-4 py-3">
                     <div className="min-w-0">
                        <p className="truncate text-sm font-semibold">
                           {previewItem.sourceName}
                        </p>
                        <p className="text-xs text-slate-500">
                           Bandingkan PDF sebelum dan sesudah kompresi.
                        </p>
                     </div>
                     <button
                        type="button"
                        onClick={closePreview}
                        className="shrink-0 rounded-full border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700"
                     >
                        Tutup
                     </button>
                  </div>

                  <div className="grid gap-3 p-4 lg:grid-cols-2">
                     <div className="overflow-hidden rounded-lg border border-slate-200">
                        <div className="flex items-center justify-between bg-slate-50 px-3 py-2 text-xs font-medium text-slate-600">
                           <span>Sebelum</span>
                           <span>{formatBytes(previewItem.originalSize)}</span>
                        </div>
                        <iframe
                           src={previewItem.originalPreviewUrl}
                           title={`Sebelum: ${previewItem.sourceName}`}
                           className="h-[55vh] w-full bg-white lg:h-[70vh]"
                        />
                     </div>

                     <div className="overflow-hidden rounded-lg border border-slate-200">
                        <div className="flex items-center justify-between bg-slate-50 px-3 py-2 text-xs font-medium text-slate-600">
                           <span>Sesudah</span>
                           <span>{formatBytes(previewItem.compressedSize)}</span>
                        </div>
                        <iframe
                           src={previewItem.previewUrl}
                           title={`Sesudah: ${previewItem.sourceName}`}
                           className="h-[55vh] w-full bg-white lg:h-[70vh]"
                        />
                     </div>
                  </div>
               </div>
            )}
         </dialog>
      </div>
   );
}
