'use strict';
// Selected UI language, never the buyer's language or the phone locale.
const labels={
 ko:['신규 주문 접수','긴급 취소 요청','발주 실행센터에서 확인해 주세요.','시험 알림'],
 en:['New paid order','Urgent cancellation request','Check the dispatch center.','Test only'],
 zh:['新订单已付款','紧急取消申请','请查看采购中心。','测试通知'],
 tw:['新訂單已付款','緊急取消申請','請查看採購中心。','測試通知'],
 vi:['Đơn hàng mới đã thanh toán','Yêu cầu hủy đơn khẩn cấp','Vui lòng kiểm tra trung tâm đặt hàng.','Thông báo thử nghiệm'],
 ja:['新規注文の決済完了','緊急のキャンセル申請','発注センターをご確認ください。','テスト通知'],
 th:['มีคำสั่งซื้อใหม่ที่ชำระแล้ว','คำขอยกเลิกด่วน','โปรดตรวจสอบที่ศูนย์จัดซื้อ','การแจ้งเตือนทดสอบ'],
 uz:['Yangi buyurtma to‘landi','Shoshilinch bekor qilish so‘rovi','Buyurtmalar markazini tekshiring.','Sinov xabari'],
 ne:['नयाँ अर्डरको भुक्तानी भयो','तत्काल रद्द गर्ने अनुरोध','अर्डर केन्द्रमा हेर्नुहोस्।','परीक्षण सूचना'],
 km:['ការបញ្ជាទិញថ្មីបានបង់ប្រាក់','សំណើលុបចោលបន្ទាន់','សូមពិនិត្យមជ្ឈមណ្ឌលបញ្ជាទិញ។','ការជូនដំណឹងសាកល្បង'],
 id:['Pesanan baru telah dibayar','Permintaan pembatalan mendesak','Periksa pusat pemesanan.','Notifikasi uji coba'],
 tl:['Bayad na ang bagong order','Agarang kahilingang magkansela','Tingnan ang sentro ng mga order.','Pagsubok lang'],
 mn:['Шинэ захиалга төлөгдлөө','Цуцлах яаралтай хүсэлт','Захиалгын төвийг шалгана уу.','Туршилтын мэдэгдэл'],
 my:['အော်ဒါအသစ် ငွေပေးချေပြီးပါပြီ','အရေးပေါ် ပယ်ဖျက်ရန် တောင်းဆိုမှု','အော်ဒါစင်တာတွင် စစ်ဆေးပါ။','စမ်းသပ်အသိပေးချက်'],
 kk:['Жаңа тапсырыс төленді','Шұғыл бас тарту сұрауы','Тапсырыс орталығын тексеріңіз.','Сынақ хабарламасы'],
 si:['නව ඇණවුමට ගෙවා ඇත','හදිසි අවලංගු කිරීමේ ඉල්ලීම','ඇණවුම් මධ්‍යස්ථානය බලන්න.','පරීක්ෂණ දැනුම්දීම'],
 ru:['Новый оплаченный заказ','Срочная заявка на отмену','Проверьте центр закупок.','Тестовое уведомление'],
 bn:['নতুন অর্ডারের অর্থ পরিশোধ হয়েছে','জরুরি বাতিলের অনুরোধ','অর্ডার কেন্দ্র দেখুন।','পরীক্ষামূলক বিজ্ঞপ্তি'],
 ur:['نئے آرڈر کی ادائیگی ہو گئی','منسوخی کی فوری درخواست','آرڈر سینٹر دیکھیں۔','آزمائشی اطلاع'],
 lo:['ຄຳສັ່ງຊື້ໃໝ່ຊຳລະແລ້ວ','ຄຳຂໍຍົກເລີກດ່ວນ','ກະລຸນາກວດສອບສູນສັ່ງຊື້.','ແຈ້ງເຕືອນທົດສອບ'],
 hi:['नए ऑर्डर का भुगतान हुआ','रद्द करने का तत्काल अनुरोध','ऑर्डर केंद्र देखें।','परीक्षण सूचना'],
 tr:['Yeni sipariş ödendi','Acil iptal talebi','Sipariş merkezini kontrol edin.','Test bildirimi'],
 fa:['سفارش جدید پرداخت شد','درخواست فوری لغو','مرکز سفارش‌ها را بررسی کنید.','اعلان آزمایشی'],
 es:['Nuevo pedido pagado','Solicitud urgente de cancelación','Consulta el centro de pedidos.','Aviso de prueba'],
 fr:['Nouvelle commande payée','Demande urgente d’annulation','Consultez le centre de commandes.','Notification de test']
};
const auth={
 ko:'쿠팡 결제 추가 인증 필요',en:'Complete payment verification in Coupang',zh:'请在酷澎完成支付验证',tw:'請在酷澎完成付款驗證',vi:'Cần xác thực thanh toán trên Coupang',ja:'Coupangで決済の追加認証が必要です',th:'ต้องยืนยันการชำระเงินใน Coupang',uz:'Coupang to‘lovini tasdiqlang',ne:'Coupang मा भुक्तानी प्रमाणित गर्नुहोस्',km:'សូមផ្ទៀងផ្ទាត់ការទូទាត់នៅ Coupang',id:'Verifikasi pembayaran di Coupang',tl:'Kumpirmahin ang pagbabayad sa Coupang',mn:'Coupang төлбөрөө баталгаажуулна уу',my:'Coupang တွင် ငွေပေးချေမှုကို အတည်ပြုပါ',kk:'Coupang төлемін растаңыз',si:'Coupang ගෙවීම තහවුරු කරන්න',ru:'Подтвердите платёж в Coupang',bn:'Coupang-এ পেমেন্ট যাচাই করুন',ur:'Coupang پر ادائیگی کی تصدیق کریں',lo:'ຢືນຢັນການຈ່າຍເງິນໃນ Coupang',hi:'Coupang में भुगतान सत्यापित करें',tr:'Coupang ödemesini doğrulayın',fa:'پرداخت را در Coupang تأیید کنید',es:'Verifica el pago en Coupang',fr:'Vérifiez le paiement sur Coupang'
};
function render(language,kind,shop,probe=false,order=''){
 const raw=String(language||'').trim().toLowerCase().replaceAll('_','-'),base=raw.split('-')[0];
 const key=/^zh-(tw|hk|hant|mo)/.test(raw)?'tw':({kr:'ko',vn:'vi',cn:'zh',jp:'ja',ph:'tl',fil:'tl',in:'id'}[base]||base);
 const source_lang=Object.hasOwn(labels,key)?key:'en';
 if(kind==='auth')return {source_lang,title:auth[source_lang],body:shop+' · '+order+' · '+labels[source_lang][2]};
 const [paid,cancel,body,test]=labels[source_lang];
 return {source_lang,title:(probe?'['+test+'] ':'')+(kind==='cancel'?cancel:paid),body:shop+' · '+(probe?test:body)};
}
module.exports={render,labels};
