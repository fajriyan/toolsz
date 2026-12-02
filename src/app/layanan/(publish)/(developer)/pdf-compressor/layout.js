export const metadata = {
  title: "PDF Compressor | Developer Tools",
  description:
    "Kompres PDF 100% di browser. Kami tidak menyimpan atau mengunggah file Anda sama sekali.",
  robots:
    "follow, index, max-snippet:-1, max-video-preview:-1, max-image-preview:large",
  alternates: {
    canonical: `${process.env.SITE_URL}/layanan/pdf-compressor`,
  },
  openGraph: {
    title: "PDF Compressor | Developer Tools",
    description:
      "Kompres PDF 100% di browser. Kami tidak menyimpan atau mengunggah file Anda sama sekali.",
    url: `${process.env.SITE_URL}/layanan/pdf-compressor`,
    type: "website",
    images: [
      {
        url: "/_next/image?url=%2Ffavicon.png&w=96&q=75",
        width: 200,
        height: 200,
        alt: "Layanan Toolsz",
      },
    ],
    site_name: "Toolsz",
  },
};

const LayoutDefault = ({ children }) => {
  return <>{children}</>;
};

export default LayoutDefault;
