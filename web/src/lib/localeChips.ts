// Language-first starter chips: 3 to 4 plain, locally relevant app ideas per language, shown above the generic ideas on the Create
// page and on the landing page. Off unless NEXT_PUBLIC_LANGUAGE_FIRST is exactly "true" at build time; with it off nothing here is used.
//
// These are idea chips, not shop packs: a small-business order list, a price list, a booking page, a class schedule. They are a cheap
// demand test (docs/language-first-chips.md): which language and which idea gets tapped, and what the tap leads to.
//
// NATIVE REVIEW: every label, heading and prompt below is a machine-assisted draft that no native speaker has read. Do not describe any
// of it as native quality until one has. The list of strings is in docs/language-first-chips.md.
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
      { id: 'en_prices', label: 'Price list', prompt: 'Build a price list page for my shop with product names, prices and categories, a search box, and a share button so customers can send it on. Make it easy for me to change prices from my phone.' },
      { id: 'en_booking', label: 'Booking page', prompt: 'Build a simple booking page for a small business: the customer picks a service, a day and a time slot and leaves a name and phone number, and I see all of the day\'s bookings in one list.' },
      { id: 'en_schedule', label: 'Class schedule', prompt: 'Build a weekly class schedule app: classes with day, time and room, a different colour for each subject, a today view that highlights the next class, and a list of homework to do.' },
    ],
  },
  es419: {
    key: 'es419', lang: 'es-419', code: 'es', dir: 'ltr',
    heading: 'Ideas para empezar',
    chips: [
      { id: 'es419_orders', label: 'Lista de pedidos', prompt: 'Crea una app para llevar los pedidos de mi negocio: anoto el nombre del cliente, lo que pidió y la cantidad, marco cada pedido como pendiente, en preparación o entregado, y veo quién todavía me debe. Que funcione bien en el celular y que todo el texto esté en español.' },
      { id: 'es419_prices', label: 'Lista de precios', prompt: 'Haz una página con la lista de precios de mi negocio: productos con foto, precio y categoría, un buscador y un botón para compartirla con mis clientes. Quiero poder cambiar los precios fácilmente desde el celular. Todo el texto en español.' },
      { id: 'es419_booking', label: 'Turnos y citas', prompt: 'Crea una página sencilla para reservar turnos: el cliente elige el servicio, el día y la hora, deja su nombre y su teléfono, y yo veo todas las reservas del día en una lista. Todo el texto en español.' },
      { id: 'es419_schedule', label: 'Horario de clases', prompt: 'Haz una app con el horario de clases de la semana: materias con día, hora y salón, un color para cada materia, una vista de hoy que resalte la próxima clase y una lista de tareas pendientes. Todo el texto en español.' },
    ],
  },
  ptbr: {
    key: 'ptbr', lang: 'pt-BR', code: 'pt', dir: 'ltr',
    heading: 'Ideias para começar',
    chips: [
      { id: 'ptbr_orders', label: 'Lista de pedidos', prompt: 'Crie um app para controlar os pedidos da minha lojinha: anoto o nome do cliente, os itens e a quantidade, marco o pedido como novo, em preparo ou entregue, e vejo quem ainda não pagou. Tem que funcionar bem no celular, com todo o texto em português.' },
      { id: 'ptbr_prices', label: 'Tabela de preços', prompt: 'Faça uma página com o catálogo e a tabela de preços do meu negócio: produtos com foto, preço e categoria, busca e um botão para compartilhar com os clientes. Quero conseguir mudar os preços pelo celular. Todo o texto em português.' },
      { id: 'ptbr_booking', label: 'Agendamento', prompt: 'Crie uma página simples de agendamento: o cliente escolhe o serviço, o dia e o horário e deixa nome e telefone, e eu vejo todos os agendamentos do dia numa lista. Todo o texto em português.' },
      { id: 'ptbr_sales', label: 'Vendas do dia', prompt: 'Faça um app para anotar as vendas do dia e o estoque da minha loja: registro cada venda com produto e valor, vejo o total do dia e do mês e um aviso quando um produto estiver acabando. Todo o texto em português.' },
    ],
  },
  id: {
    key: 'id', lang: 'id', code: 'id', dir: 'ltr',
    heading: 'Ide untuk memulai',
    chips: [
      { id: 'id_orders', label: 'Catatan pesanan', prompt: 'Buatkan aplikasi untuk mencatat pesanan pelanggan di usaha kecil saya: nama pelanggan, barang dan jumlahnya, status pesanan (baru, diproses, selesai), dan daftar yang belum bayar. Harus nyaman dipakai di HP dan semua teks dalam bahasa Indonesia.' },
      { id: 'id_sales', label: 'Penjualan harian', prompt: 'Buatkan aplikasi kasir sederhana untuk warung atau toko saya: catat penjualan harian dengan nama barang dan harga, lihat total hari ini dan bulan ini, dan stok barang yang hampir habis. Semua teks dalam bahasa Indonesia.' },
      { id: 'id_booking', label: 'Halaman booking', prompt: 'Buatkan halaman pemesanan sederhana: pelanggan memilih layanan, tanggal dan jam, lalu mengisi nama dan nomor HP, dan saya melihat semua pesanan per hari dalam satu daftar. Semua teks dalam bahasa Indonesia.' },
      { id: 'id_schedule', label: 'Jadwal pelajaran', prompt: 'Buatkan aplikasi jadwal pelajaran mingguan: mata pelajaran dengan hari, jam dan ruang, warna berbeda untuk tiap mata pelajaran, tampilan hari ini yang menyorot pelajaran berikutnya, dan daftar tugas. Semua teks dalam bahasa Indonesia.' },
    ],
  },
  hinglish: {
    key: 'hinglish', lang: 'hi-Latn', code: 'hi', dir: 'ltr',
    heading: 'Shuru karne ke liye idea',
    chips: [
      { id: 'hinglish_khata', label: 'Udhar khata', prompt: 'Ek simple udhar khata app banao jisme har customer ka naam, kitna udhar diya, kitna wapas aaya aur kitna baaki hai dikhe. Naya udhar aur jama karne ke liye bade buttons ho, naam se search ho, aur phone par aaram se chale. App ki saari likhawat Hinglish (Roman) me rakho.' },
      { id: 'hinglish_orders', label: 'Order list', prompt: 'Meri chhoti dukan ke liye order list app banao: customer ka naam, kya order kiya aur kitna, order ko naya, ban raha hai ya de diya gaya mark karna, aur kiska paisa baaki hai ye dikhana. Phone par chale aur saari likhawat Hinglish me ho.' },
      { id: 'hinglish_prices', label: 'Rate list', prompt: 'Meri dukan ki rate list ka page banao: saaman ka naam, daam aur category, search box, aur customer ko bhejne ke liye share button. Main phone se daam aasani se badal saku. Saari likhawat Hinglish me ho.' },
      { id: 'hinglish_attendance', label: 'Mazdoor hazri', prompt: 'Mazdooron ki roz ki hazri aur dihadi ka app banao: har kaamgaar ka naam, aaj aaya ya nahi, mahine me kitne din aaya aur kitna paisa banta hai. Phone par aasani se chale aur saari likhawat Hinglish me ho.' },
    ],
  },
  hi: {
    key: 'hi', lang: 'hi', code: 'hi', dir: 'ltr',
    heading: 'शुरू करने के लिए आइडिया',
    chips: [
      { id: 'hi_khata', label: 'उधार खाता', prompt: 'दुकान के लिए एक सरल उधार खाता ऐप बनाओ: हर ग्राहक का नाम, कितना उधार दिया, कितना वापस आया और कितना बाकी है। नया उधार और जमा दर्ज करने के लिए बड़े बटन हों, नाम से खोज हो, और फ़ोन पर आराम से चले। ऐप का सारा लिखा हुआ हिंदी में हो।' },
      { id: 'hi_orders', label: 'ऑर्डर सूची', prompt: 'मेरी छोटी दुकान के लिए ऑर्डर सूची ऐप बनाओ: ग्राहक का नाम, क्या मँगाया और कितना, ऑर्डर को नया, तैयार हो रहा है या दे दिया गया चिह्नित करना, और किसका पैसा बाकी है यह दिखाना। फ़ोन पर चले और सारा लिखा हुआ हिंदी में हो।' },
      { id: 'hi_prices', label: 'रेट लिस्ट', prompt: 'मेरी दुकान की रेट लिस्ट का पेज बनाओ: सामान का नाम, दाम और श्रेणी, खोज का बॉक्स, और ग्राहकों को भेजने के लिए शेयर बटन। मैं फ़ोन से दाम आसानी से बदल सकूँ। सारा लिखा हुआ हिंदी में हो।' },
      { id: 'hi_attendance', label: 'मज़दूर हाज़िरी', prompt: 'मज़दूरों की रोज़ की हाज़िरी और दिहाड़ी का ऐप बनाओ: हर कामगार का नाम, आज आया या नहीं, महीने में कितने दिन आया और कितना पैसा बनता है। फ़ोन पर आसानी से चले और सारा लिखा हुआ हिंदी में हो।' },
    ],
  },
  ar: {
    key: 'ar', lang: 'ar', code: 'ar', dir: 'rtl',
    heading: 'أفكار للبدء',
    chips: [
      { id: 'ar_orders', label: 'قائمة الطلبات', prompt: 'أنشئ تطبيقًا لإدارة طلبات مشروعي الصغير: اسم الزبون والأصناف والكمية، وتحديد حالة كل طلب (جديد، قيد التحضير، تم التسليم)، وعرض الزبائن الذين لم يدفعوا بعد. يعمل بسهولة على الجوال وكل النصوص بالعربية مع واجهة من اليمين إلى اليسار.' },
      { id: 'ar_prices', label: 'قائمة الأسعار', prompt: 'أنشئ صفحة بقائمة أسعار متجري: المنتجات مع الصورة والسعر والتصنيف، ومربع بحث، وزر لمشاركة القائمة مع الزبائن. أريد أن أعدّل الأسعار بسهولة من الجوال. كل النصوص بالعربية مع واجهة من اليمين إلى اليسار.' },
      { id: 'ar_booking', label: 'حجز المواعيد', prompt: 'أنشئ صفحة بسيطة لحجز المواعيد: يختار الزبون الخدمة واليوم والوقت ويكتب اسمه ورقم جواله، وأرى كل حجوزات اليوم في قائمة واحدة. كل النصوص بالعربية مع واجهة من اليمين إلى اليسار.' },
      { id: 'ar_schedule', label: 'جدول الحصص', prompt: 'أنشئ تطبيقًا لجدول الحصص الأسبوعي: المواد مع اليوم والوقت والقاعة، ولون مختلف لكل مادة، وعرض لليوم يُبرز الحصة القادمة، وقائمة بالواجبات. كل النصوص بالعربية مع واجهة من اليمين إلى اليسار.' },
    ],
  },
  tr: {
    key: 'tr', lang: 'tr', code: 'tr', dir: 'ltr',
    heading: 'Başlamak için fikirler',
    chips: [
      { id: 'tr_orders', label: 'Sipariş listesi', prompt: 'Küçük işletmem için bir sipariş takip uygulaması yap: müşteri adı, ürünler ve adet, her siparişin durumu (yeni, hazırlanıyor, teslim edildi) ve henüz ödeme yapmamış müşterilerin listesi. Telefonda rahat kullanılsın, tüm yazılar Türkçe olsun.' },
      { id: 'tr_prices', label: 'Fiyat listesi', prompt: 'Dükkânım için bir fiyat listesi sayfası yap: ürün adı, fiyat ve kategori, arama kutusu ve müşterilere göndermek için paylaş düğmesi. Fiyatları telefondan kolayca değiştirebileyim. Tüm yazılar Türkçe olsun.' },
      { id: 'tr_booking', label: 'Randevu sayfası', prompt: 'Basit bir randevu sayfası yap: müşteri hizmeti, günü ve saati seçsin, adını ve telefon numarasını yazsın; ben de günün tüm randevularını tek listede göreyim. Tüm yazılar Türkçe olsun.' },
      { id: 'tr_schedule', label: 'Ders programı', prompt: 'Haftalık ders programı uygulaması yap: dersler gün, saat ve sınıf bilgisiyle, her derse ayrı renk, bugünü gösteren ve sıradaki dersi öne çıkaran bir görünüm ve ödev listesi. Tüm yazılar Türkçe olsun.' },
    ],
  },
  vi: {
    key: 'vi', lang: 'vi', code: 'vi', dir: 'ltr',
    heading: 'Ý tưởng để bắt đầu',
    chips: [
      { id: 'vi_orders', label: 'Quản lý đơn hàng', prompt: 'Hãy làm ứng dụng ghi đơn hàng cho cửa hàng nhỏ của tôi: tên khách, món hàng và số lượng, trạng thái từng đơn (mới, đang chuẩn bị, đã giao) và danh sách khách còn nợ. Dùng thoải mái trên điện thoại, toàn bộ chữ trong ứng dụng bằng tiếng Việt.' },
      { id: 'vi_prices', label: 'Bảng giá', prompt: 'Hãy làm một trang bảng giá cho cửa hàng của tôi: tên sản phẩm, giá và danh mục, ô tìm kiếm, và nút chia sẻ để gửi cho khách. Tôi muốn sửa giá dễ dàng trên điện thoại. Toàn bộ chữ bằng tiếng Việt.' },
      { id: 'vi_booking', label: 'Đặt lịch hẹn', prompt: 'Hãy làm một trang đặt lịch đơn giản: khách chọn dịch vụ, ngày và giờ rồi để lại tên và số điện thoại, còn tôi xem tất cả lịch hẹn trong ngày trong một danh sách. Toàn bộ chữ bằng tiếng Việt.' },
      { id: 'vi_schedule', label: 'Thời khóa biểu', prompt: 'Hãy làm ứng dụng thời khóa biểu theo tuần: môn học kèm thứ, giờ và phòng, mỗi môn một màu, màn hình hôm nay làm nổi bật tiết học tiếp theo và danh sách bài tập. Toàn bộ chữ bằng tiếng Việt.' },
    ],
  },
};

/** Site languages that already have their own chip set: a person who chose one of these sees its set. */
const SITE_LOCALE_SET: Record<string, ChipLocale['key']> = { es: 'es419', pt: 'ptbr', hi: 'hi' };
/** First browser language to chip set. A tag is lower-cased; the part before the first dash decides, with the exceptions below. */
const BROWSER_SET: Record<string, ChipLocale['key']> = { en: 'en', es: 'es419', pt: 'ptbr', id: 'id', in: 'id', hi: 'hi', ar: 'ar', tr: 'tr', vi: 'vi' };

/**
 * Which chip set to show, or null for none (a site language with no set here, or a browser language outside the list).
 * 0. Hindi in Latin letters (`hi-Latn` first in the browser list) on an English or Hindi site: the Hinglish set.
 * 1. The site language, when it is Spanish, Portuguese or Hindi.
 * 2. A site language we have no set for (French, German, Japanese, Chinese, Korean, Italian): none, so nobody sees English ideas under a French page.
 * 3. English site language: the FIRST browser language decides (the site falls back to English for Arabic, Turkish, Vietnamese and
 *    Indonesian browsers, which is the point). Hindi in Latin letters (`hi-Latn`) and English set to India (`en-IN`) get the Hinglish set.
 *    The en-IN rule is an assumption, not evidence: a person who prefers English there sees Hinglish chips. Tap shares by chip id will show it.
 */
export function chipLocaleFor(siteLocale: string | undefined, languages: readonly string[] | undefined): ChipLocale | null {
  const site = (siteLocale || 'en').toLowerCase();
  const first = (languages ?? []).find((l) => typeof l === 'string' && l.trim());
  const tag = first ? first.trim().toLowerCase().replace(/_/g, '-') : '';
  // Hindi written in Latin letters: the site maps it to Hindi, so check it before the site language
  if (tag === 'hi-latn' && (site === 'en' || site === 'hi')) return CHIP_LOCALES.hinglish;
  if (site !== 'en') return Object.hasOwn(SITE_LOCALE_SET, site) ? CHIP_LOCALES[SITE_LOCALE_SET[site]] : null;
  if (!first) return CHIP_LOCALES.en;
  if (tag === 'en-in') return CHIP_LOCALES.hinglish;
  const primary = tag.split('-')[0];
  if (!Object.hasOwn(BROWSER_SET, primary)) return null;
  return CHIP_LOCALES[BROWSER_SET[primary]];
}

/** Every chip id in the catalog (the backend test reads the source for these). */
export const ALL_CHIP_IDS: string[] = Object.values(CHIP_LOCALES).flatMap((l) => l.chips.map((c) => c.id));
