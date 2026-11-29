// Language-first starter chips: 3 to 4 plain, locally relevant app ideas per language, shown above the generic ideas on the Create
// page and on the landing page. Off unless NEXT_PUBLIC_LANGUAGE_FIRST is exactly "true" at build time; with it off nothing here is used.
//
// These are idea chips, not shop packs: a small-business order list, a price list, a booking page, a class schedule. They are a cheap
// demand test (docs/language-first-chips.md): which language and which idea gets tapped, and what the tap leads to.
//
// NATIVE REVIEW: every label, heading and prompt below is a machine-assisted draft that no native speaker has read. Do not describe any
// of it as native quality until one has. The list of strings is in docs/language-first-chips.md.
//
// The generator builds single-device apps: what a person enters is saved in their own browser and nobody else sees it. So every chip is an
// OWNER-ONLY tool (an order list, a price list the owner fills in and copies or prints, a booking diary the owner keeps, a class timetable,
// a credit ledger, attendance), never "the customer picks / books / sees". The booking and price chips say the data stays on this device.
// Replace these with shared-data ideas only once the platform really stores data for several people.
//
// A chip's id (`<locale>_<idea>`) is what the usage events record. The backend refuses ids it does not know
// (backend/lib/promptTags.js CHIP_IDS); a test keeps the two lists in step.

export const LANGUAGE_FIRST: boolean = process.env.NEXT_PUBLIC_LANGUAGE_FIRST === 'true';

export interface LocaleChip {
  id: string;
  label: string;
  prompt: string;
}

export interface ChipLocale {
  /** Set key, also the part of each chip id before the underscore. */
  key: 'en' | 'es419' | 'ptbr' | 'id' | 'hinglish' | 'hi' | 'ar' | 'tr' | 'vi';
  /** BCP 47 tag for the lang attribute. */
  lang: string;
  /** The two-letter language code sent with a chip tap (hinglish and hi are both "hi"; the chip id tells them apart). */
  code: string;
  dir: 'ltr' | 'rtl';
  heading: string;
  chips: LocaleChip[];
}

export const CHIP_LOCALES: Record<ChipLocale['key'], ChipLocale> = {
  en: {
    key: 'en', lang: 'en', code: 'en', dir: 'ltr',
    heading: 'Ideas for a small business',
    chips: [
      { id: 'en_orders', label: 'Order list', prompt: 'Build a simple order list for a small business: add an order with the customer name, items and quantity, mark it as new, in progress or delivered, show which customers still owe money, and search by customer. It should work well on a phone.' },
      { id: 'en_prices', label: 'Price list', prompt: 'Build a price list for my shop that I fill in on my phone: product name, price and category, a search box, a button that copies the whole list as text to send in a chat, and a print view. It stays on this device.' },
      { id: 'en_booking', label: 'Booking diary', prompt: 'Build a booking diary only I use for my small business: I add each booking with the customer name, phone number, service, day and time, see the day\'s bookings in time order, mark them done or cancelled, and get a warning when two overlap. It stays on this device.' },
      { id: 'en_schedule', label: 'Class schedule', prompt: 'Build a weekly class schedule app: classes with day, time and room, a different colour for each subject, a today view that highlights the next class, and a list of homework to do.' },
    ],
  },
  es419: {
    key: 'es419', lang: 'es-419', code: 'es', dir: 'ltr',
    heading: 'Ideas para empezar',
    chips: [
      { id: 'es419_orders', label: 'Lista de pedidos', prompt: 'Crea una app para llevar los pedidos de mi negocio: anoto el nombre del cliente, lo que pidió y la cantidad, marco cada pedido como pendiente, en preparación o entregado, y veo quién todavía me debe. Que funcione bien en el celular y que todo el texto esté en español.' },
      { id: 'es419_prices', label: 'Lista de precios', prompt: 'Haz una lista de precios para mi negocio que yo lleno desde el celular: producto, precio y categoría, un buscador, un botón que copia toda la lista como texto para mandarla por chat y una vista para imprimir. Se guarda en este celular. Todo el texto en español.' },
      { id: 'es419_booking', label: 'Agenda de citas', prompt: 'Crea una agenda de citas que solo uso yo para mi negocio: anoto cada cita con el nombre del cliente, su teléfono, el servicio, el día y la hora, veo las citas del día en orden, las marco como hechas o canceladas y me avisa si dos se cruzan. Se guarda en este celular. Todo el texto en español.' },
      { id: 'es419_schedule', label: 'Horario de clases', prompt: 'Haz una app con el horario de clases de la semana: materias con día, hora y aula, un color para cada materia, una vista de hoy que resalte la próxima clase y una lista de tareas. Todo el texto en español.' },
    ],
  },
  ptbr: {
    key: 'ptbr', lang: 'pt-BR', code: 'pt', dir: 'ltr',
    heading: 'Ideias para começar',
    chips: [
      { id: 'ptbr_orders', label: 'Lista de pedidos', prompt: 'Crie um app para controlar os pedidos da minha lojinha: anoto o nome do cliente, os itens e a quantidade, marco o pedido como novo, em preparo ou entregue, e vejo quem ainda não pagou. Tem que funcionar bem no celular, com todo o texto em português.' },
      { id: 'ptbr_prices', label: 'Tabela de preços', prompt: 'Faça uma tabela de preços do meu negócio que eu preencho pelo celular: produto, preço e categoria, busca, um botão que copia a lista inteira como texto para mandar no chat e uma versão para imprimir. Fica salva neste celular. Todo o texto em português.' },
      { id: 'ptbr_booking', label: 'Agenda de horários', prompt: 'Crie uma agenda de horários só para eu usar no meu negócio: anoto cada atendimento com nome do cliente, telefone, serviço, dia e hora, vejo os atendimentos do dia em ordem, marco como feito ou cancelado e recebo um aviso quando dois horários se chocam. Fica salva neste celular. Todo o texto em português.' },
      { id: 'ptbr_sales', label: 'Vendas do dia', prompt: 'Faça um app para anotar as vendas do dia e o estoque da minha loja: registro cada venda com produto e valor, vejo o total do dia e do mês e um aviso quando um produto estiver acabando. Todo o texto em português.' },
    ],
  },
  id: {
    key: 'id', lang: 'id', code: 'id', dir: 'ltr',
    heading: 'Ide untuk memulai',
    chips: [
      { id: 'id_orders', label: 'Catatan pesanan', prompt: 'Buatkan aplikasi untuk mencatat pesanan pelanggan di usaha kecil saya: nama pelanggan, barang dan jumlahnya, status pesanan (baru, diproses, selesai), dan daftar yang belum bayar. Harus nyaman dipakai di HP dan semua teks dalam bahasa Indonesia.' },
      { id: 'id_sales', label: 'Penjualan harian', prompt: 'Buatkan aplikasi kasir sederhana untuk warung atau toko saya: catat penjualan harian dengan nama barang dan harga, lihat total hari ini dan bulan ini, dan stok barang yang hampir habis. Semua teks dalam bahasa Indonesia.' },
      { id: 'id_booking', label: 'Buku reservasi', prompt: 'Buatkan buku reservasi yang hanya saya pakai untuk usaha saya: catat setiap reservasi dengan nama pelanggan, nomor HP, layanan, hari dan jam, lihat reservasi hari ini berurutan, tandai selesai atau batal, dan beri peringatan kalau dua reservasi bentrok. Tersimpan di HP ini. Semua teks dalam bahasa Indonesia.' },
      { id: 'id_schedule', label: 'Jadwal pelajaran', prompt: 'Buatkan aplikasi jadwal pelajaran mingguan: mata pelajaran dengan hari, jam dan ruang, warna berbeda untuk tiap mata pelajaran, tampilan hari ini yang menyorot pelajaran berikutnya, dan daftar tugas. Semua teks dalam bahasa Indonesia.' },
    ],
  },
  hinglish: {
    key: 'hinglish', lang: 'hi-Latn', code: 'hi', dir: 'ltr',
    heading: 'Shuru karne ke liye idea',
    chips: [
      { id: 'hinglish_khata', label: 'Udhar khata', prompt: 'Ek simple udhar khata app banao jisme har customer ka naam, kitna udhar diya, kitna wapas aaya aur kitna baaki hai dikhe. Naya udhar aur jama karne ke liye bade buttons ho, naam se search ho, poori list copy ya print karne ka button ho aur phone par aaram se chale. App ka saara text Hinglish (Roman) me ho.' },
      { id: 'hinglish_orders', label: 'Order list', prompt: 'Meri chhoti dukan ke liye order list app banao: customer ka naam, kya order kiya aur kitna, order ko naya, ban raha hai ya de diya gaya mark karna, aur kiska paisa baaki hai ye dikhana. Phone par chale aur saara text Hinglish me ho.' },
      { id: 'hinglish_prices', label: 'Rate list', prompt: 'Meri dukan ki rate list banao jo main phone par bharun: saaman ka naam, daam aur category, search box, poori list ko text ki tarah copy karke chat me bhejne ka button aur print ka option. List isi phone me save rahe. Saara text Hinglish me ho.' },
      { id: 'hinglish_attendance', label: 'Mazdooron ki hazri', prompt: 'Mazdooron ki roz ki hazri aur dihadi ka app banao: har kaamgaar ka naam, aaj aaya ya nahi, mahine me kitne din aaya aur kitna paisa banta hai. Phone par aasani se chale, poora hisaab copy ya print karne ka button ho aur saara text Hinglish me ho.' },
    ],
  },
  hi: {
    key: 'hi', lang: 'hi', code: 'hi', dir: 'ltr',
    heading: 'शुरू करने के लिए आइडिया',
    chips: [
      { id: 'hi_khata', label: 'उधारी खाता', prompt: 'दुकान के लिए एक आसान उधारी खाता ऐप बनाओ: हर ग्राहक का नाम, कितना उधार दिया, कितना वापस आया और कितना बाकी है। नया उधार और जमा दर्ज करने के लिए बड़े बटन हों, नाम से सर्च हो, पूरी लिस्ट कॉपी या प्रिंट करने का बटन हो और फ़ोन पर आराम से चले। सारा टेक्स्ट हिंदी में हो।' },
      { id: 'hi_orders', label: 'ऑर्डर सूची', prompt: 'मेरी छोटी दुकान के लिए ऑर्डर सूची ऐप बनाओ: ग्राहक का नाम, क्या मँगाया और कितना, ऑर्डर को नया, तैयार हो रहा है या दे दिया गया मार्क करना, और किसका पैसा बाकी है यह दिखाना। फ़ोन पर चले और सारा टेक्स्ट हिंदी में हो।' },
      { id: 'hi_prices', label: 'रेट लिस्ट', prompt: 'अपनी दुकान की रेट लिस्ट बनाओ जिसे मैं फ़ोन से भरूँ: सामान का नाम, दाम और श्रेणी, सर्च बॉक्स, पूरी लिस्ट को टेक्स्ट की तरह कॉपी करके चैट में भेजने का बटन और प्रिंट का विकल्प। लिस्ट इसी फ़ोन में सेव रहे। सारा टेक्स्ट हिंदी में हो।' },
      { id: 'hi_attendance', label: 'मज़दूर हाज़िरी', prompt: 'मज़दूरों की रोज़ की हाज़िरी और दिहाड़ी का ऐप बनाओ: हर कामगार का नाम, आज आया या नहीं, महीने में कितने दिन आया और कितना पैसा बनता है। फ़ोन पर आसानी से चले, पूरा हिसाब कॉपी या प्रिंट करने का बटन हो और सारा टेक्स्ट हिंदी में हो।' },
    ],
  },
  ar: {
    key: 'ar', lang: 'ar', code: 'ar', dir: 'rtl',
    heading: 'أفكار للبدء',
    chips: [
      { id: 'ar_orders', label: 'قائمة الطلبات', prompt: 'أنشئ تطبيقًا لإدارة طلبات مشروعي الصغير: اسم العميل والأصناف والكمية، وتحديد حالة كل طلب (جديد، قيد التحضير، تم التسليم)، وعرض العملاء الذين لم يدفعوا بعد. يعمل بسهولة على الهاتف وكل النصوص بالعربية مع واجهة من اليمين إلى اليسار.' },
      { id: 'ar_prices', label: 'قائمة الأسعار', prompt: 'أنشئ قائمة أسعار لمتجري أملؤها من الهاتف: اسم المنتج والسعر والتصنيف، ومربع بحث، وزرًّا ينسخ القائمة كاملة كنص لإرسالها في محادثة، وخيارًا للطباعة. تبقى القائمة محفوظة على هذا الهاتف. كل النصوص بالعربية مع واجهة من اليمين إلى اليسار.' },
      { id: 'ar_booking', label: 'دفتر المواعيد', prompt: 'أنشئ دفتر مواعيد أستخدمه وحدي لمشروعي: أسجّل كل موعد باسم العميل ورقم هاتفه والخدمة واليوم والوقت، وأرى مواعيد اليوم مرتبة بالوقت، وأحدد الموعد كمنتهٍ أو ملغى، ويظهر تنبيه إذا تعارض موعدان. يبقى محفوظًا على هذا الهاتف. كل النصوص بالعربية مع واجهة من اليمين إلى اليسار.' },
      { id: 'ar_schedule', label: 'جدول الحصص', prompt: 'أنشئ تطبيقًا لجدول الحصص الأسبوعي: المواد مع اليوم والوقت والقاعة، ولون مختلف لكل مادة، وعرض لليوم يُبرز الحصة القادمة، وقائمة بالواجبات. كل النصوص بالعربية مع واجهة من اليمين إلى اليسار.' },
    ],
  },
  tr: {
    key: 'tr', lang: 'tr', code: 'tr', dir: 'ltr',
    heading: 'Başlamak için fikirler',
    chips: [
      { id: 'tr_orders', label: 'Sipariş listesi', prompt: 'Küçük işletmem için bir sipariş takip uygulaması yap: müşteri adı, ürünler ve adet, her siparişin durumu (yeni, hazırlanıyor, teslim edildi) ve borcu olan müşterilerin listesi. Telefonda rahat kullanılsın, tüm yazılar Türkçe olsun.' },
      { id: 'tr_prices', label: 'Fiyat listesi', prompt: 'Dükkânım için telefondan doldurduğum bir fiyat listesi yap: ürün adı, fiyat ve kategori, arama kutusu, listenin tamamını metin olarak kopyalayıp sohbette göndermek için bir buton ve yazdırma görünümü. Liste bu telefonda kayıtlı kalsın. Tüm yazılar Türkçe olsun.' },
      { id: 'tr_booking', label: 'Randevu defteri', prompt: 'Sadece benim kullandığım bir randevu defteri yap: her randevuyu müşteri adı, telefon numarası, hizmet, gün ve saatle ekleyeyim, günün randevularını saat sırasıyla göreyim, yapıldı ya da iptal diye işaretleyeyim ve iki randevu çakışırsa uyarı alayım. Bu telefonda kayıtlı kalsın. Tüm yazılar Türkçe olsun.' },
      { id: 'tr_schedule', label: 'Ders programı', prompt: 'Haftalık ders programı uygulaması yap: dersler gün, saat ve sınıf bilgisiyle, her derse ayrı renk, bugünü gösteren ve sıradaki dersi öne çıkaran bir görünüm ve ödev listesi. Tüm yazılar Türkçe olsun.' },
    ],
  },
  vi: {
    key: 'vi', lang: 'vi', code: 'vi', dir: 'ltr',
    heading: 'Ý tưởng để bắt đầu',
    chips: [
      { id: 'vi_orders', label: 'Quản lý đơn hàng', prompt: 'Hãy làm ứng dụng ghi đơn hàng cho cửa hàng nhỏ của tôi: tên khách, món hàng và số lượng, trạng thái từng đơn (mới, đang chuẩn bị, đã giao) và danh sách khách còn nợ. Dễ dùng trên điện thoại, toàn bộ nội dung trong ứng dụng bằng tiếng Việt.' },
      { id: 'vi_prices', label: 'Bảng giá', prompt: 'Hãy làm bảng giá cho cửa hàng của tôi mà tôi nhập trên điện thoại: tên sản phẩm, giá và danh mục, ô tìm kiếm, nút sao chép cả bảng giá thành văn bản để gửi trong chat và chế độ in. Bảng giá được lưu trên điện thoại này. Toàn bộ nội dung bằng tiếng Việt.' },
      { id: 'vi_booking', label: 'Sổ lịch hẹn', prompt: 'Hãy làm sổ lịch hẹn chỉ mình tôi dùng cho việc kinh doanh: ghi mỗi lịch hẹn với tên khách, số điện thoại, dịch vụ, ngày và giờ, xem lịch hẹn trong ngày theo thứ tự giờ, đánh dấu đã xong hoặc đã hủy, và cảnh báo khi hai lịch hẹn trùng nhau. Lưu trên điện thoại này. Toàn bộ nội dung bằng tiếng Việt.' },
      { id: 'vi_schedule', label: 'Thời khóa biểu', prompt: 'Hãy làm ứng dụng thời khóa biểu theo tuần: môn học kèm thứ, giờ và phòng, mỗi môn một màu, màn hình hôm nay làm nổi bật tiết học tiếp theo và danh sách bài tập. Toàn bộ nội dung bằng tiếng Việt.' },
    ],
  },
};

/** Site languages that already have their own chip set: a person who chose one of these sees its set. */
const SITE_LOCALE_SET: Record<string, ChipLocale['key']> = { es: 'es419', pt: 'ptbr', hi: 'hi' };
/** First browser language to chip set. A tag is lower-cased; the part before the first dash decides, with the exceptions below. */
const BROWSER_SET: Record<string, ChipLocale['key']> = { en: 'en', es: 'es419', pt: 'ptbr', id: 'id', in: 'id', hi: 'hi', ar: 'ar', tr: 'tr', vi: 'vi' };

/**
 * The chip sets to show, first one primary; an empty list means none (a site language with no set here, or a browser language outside the list).
 * 0. Hindi in Latin letters (`hi-Latn` first in the browser list) on an English or Hindi site: the Hinglish set.
 * 1. The site language, when it is Spanish, Portuguese or Hindi.
 * 2. A site language we have no set for (French, German, Japanese, Chinese, Korean, Italian): none, so nobody sees English ideas under a French page.
 * 3. English site language: the FIRST browser language decides (the site falls back to English for Arabic, Turkish, Vietnamese and
 *    Indonesian browsers, which is the point). English set to India (`en-IN`) gets the Hinglish set AND the English set: the Hinglish
 *    guess is not evidence, and an English-first reader there still sees chips they can use.
 * 4. A browser language with no set (Russian, Persian, ...): none.
 */
export function chipSetsFor(siteLocale: string | undefined, languages: readonly string[] | undefined): ChipLocale[] {
  const site = (siteLocale || 'en').toLowerCase();
  const first = (languages ?? []).find((l) => typeof l === 'string' && l.trim());
  const tag = first ? first.trim().toLowerCase().replace(/_/g, '-') : '';
  if (tag === 'hi-latn' && (site === 'en' || site === 'hi')) return [CHIP_LOCALES.hinglish];
  if (site !== 'en') return Object.hasOwn(SITE_LOCALE_SET, site) ? [CHIP_LOCALES[SITE_LOCALE_SET[site]]] : [];
  if (!first) return [CHIP_LOCALES.en];
  if (tag === 'en-in') return [CHIP_LOCALES.hinglish, CHIP_LOCALES.en];
  const primary = tag.split('-')[0];
  if (!Object.hasOwn(BROWSER_SET, primary)) return [];
  return [CHIP_LOCALES[BROWSER_SET[primary]]];
}

/** The primary chip set, or null (see chipSetsFor). */
export function chipLocaleFor(siteLocale: string | undefined, languages: readonly string[] | undefined): ChipLocale | null {
  return chipSetsFor(siteLocale, languages)[0] ?? null;
}

/** Every chip id in the catalog (the backend test reads the source for these). */
export const ALL_CHIP_IDS: string[] = Object.values(CHIP_LOCALES).flatMap((l) => l.chips.map((c) => c.id));
