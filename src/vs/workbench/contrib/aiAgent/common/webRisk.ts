/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * The word lists are adapted from Freefall v0.6.0 (src/freefall/safety/gate.py, src/freefall/decide/local.py),
 * Copyright (c) 2026 Freefall contributors, MIT License (its text is in ThirdPartyNotices.txt).
 *
 * CI-322: which steps on a web page ask the user every time: paying or ordering, sending, publishing, deleting, changing
 * an account. Three signs, each of them is enough:
 *
 * 1. the words of the button (its own name on the page, also in other languages) and of the message box or dialog,
 * 2. what the AI itself says the step does (`does`, `element`),
 * 3. how the page is built: a form with a card number, a message field, a settings page, a payment page, and the address
 *    a form or a link goes to ("/cart/place-order", "?action=delete").
 *
 * The words only make AnyAgent ask more often. For a button with a misleading name there is a second net: what the page then
 * sends because of the step is looked at too (REQUEST_RISKS) and waits for the user. Still not seen: a request that is sent
 * later, one whose address says nothing, an order by a plain GET address. That is a known limit, not a promise.
 */

export type WebRisk = 'pay_or_order' | 'delete' | 'publish' | 'send' | 'change_account';

/** The worst first. */
export const WEB_RISK_IDS: readonly WebRisk[] = ['pay_or_order', 'delete', 'publish', 'send', 'change_account'];

export const WEB_RISKS: Readonly<Record<WebRisk, { readonly says: string }>> = {
	pay_or_order: { says: 'This can pay, order or subscribe.' },
	delete: { says: 'This can delete or cancel something.' },
	publish: { says: 'Others can see what this publishes.' },
	send: { says: 'This can send what is written there to somebody.' },
	change_account: { says: 'This can change an account or its settings.' }
};

/** Words that stand alone (languages with spaces). */
const words = (list: string) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${list})(?![\\p{L}\\p{N}])`, 'iu');
const parts = (list: string) => new RegExp(`(?:${list})`, 'iu');

const MY = '(?:(?:an?|the|your|my|this)\\s+)?';

// allow-any-unicode-next-line
const PAY = [words(`pay|paypal|(?:make|confirm|submit|send|complete)\\s+${MY}payment|buy(?:s|ing)?|purchas(?:e|es|ing)|(?:place|complete|confirm|submit|finish|send)\\s+${MY}(?:pre-?)?(?:orders?|purchase|booking|reservation)|pre-?order|order\\s+(?:it\\s+)?(?:now|again)|re-?order|subscribe|(?:start|begin|activate|confirm)\\s+${MY}(?:paid\\s+)?(?:subscription|membership)|(?:start|begin|try)\\s+${MY}(?:\\d+[- ]day\\s+)?(?:free\\s+)?trial|upgrade(?:\\s+now|\\s+to\\s+.*)?|rent|donat(?:e|ion)|book\\s+(?:now|it)|reserve|renew|place\\s+${MY}bid|bid(?:\\s+now)?|top[- ]?up|add\\s+(?:funds|money|credit)|(?:transfer|send|wire)\\s+(?:money|funds)|transfer|withdraw|pledge`),
// allow-any-unicode-next-line
words('bezahlen|zahlen|zahlungspflichtig bestellen|kaufen|jetzt kaufen|bestellen|bestellung (?:abschicken|absenden|aufgeben|abschließen)|kauf abschließen|abonnieren|payer|acheter|commander|(?:passer|valider|confirmer) (?:la |ma |votre )?commande|s[\'’]abonner|pagar|comprar|(?:finalizar|confirmar|completar|realizar) (?:la |a |tu |sua )?(?:compra|pedido)|realizar pedido|suscribir(?:se)?|assinar|acquista|compra|paga|abbonati|(?:effettua|conferma) (?:l[\'’]|il )?ordine|kopen|afrekenen|bestelling plaatsen|kup teraz|zamawiam|satın al|купить|оплатить|заказать|оформить заказ|подписаться|оформить подписку'),
// allow-any-unicode-next-line
parts('支付|付款|购买|購買|下单|下單|立即订购|订阅|訂閱|提交订单|提交訂單|结算|結算|结账|結帳|转账|轉帳|转帐|轉賬|汇款|匯款|充值|续费|購入|支払|注文を確定|注文する|購読|送金|결제|구매|주문하|구독|송금|اشتر|ادفع|شراء|اطلب|भुगतान|खरीद')];

const DELETE = [words(`delet(?:e|es|ing|ion)|remov(?:e|es|ing|al)|eras(?:e|ing)|trash|discard|destroy|wipe|uninstall|unsubscribe|clear\\s+(?!(?:all\\s+)?(?:the\\s+)?(?:filters?|search|selection|field|text|input)).*|clear$|empty\\s+(?:.*\\s)?(?:cart|basket|trash|bin|list)|cancel\\s+(?:my\\s+|the\\s+|your\\s+)?(?:subscriptions?|membership|plan|accounts?|orders?|booking|reservation)|(?:close|deactivate|terminate)\\s+(?:my\\s+|the\\s+|your\\s+)?account`),
// allow-any-unicode-next-line
words('löschen|entfernen|abbestellen|supprimer|effacer|retirer|se désabonner|eliminar|borrar|quitar|suprimir|cancelar (?:la )?suscripción|excluir|apagar|remover|elimina|rimuovi|cancella|verwijderen|usuń|sil|удалить|стереть|отписаться'),
// allow-any-unicode-next-line
parts('删除|刪除|移除|清空|注销(?:账户|账号|帐户|帐号)|取消订阅|取消訂閱|退订|取消(?:订单|訂單)|削除|消去|解約|退会|삭제|제거|탈퇴|구독 취소|احذف|حذف|إزالة|हटा|मिटा|डिलीट')];

const PUBLISH = [words(`publish(?:es|ing)?|^post(?=$|\\s+(?:it|now|comment|reply|${MY}review))|tweet|go\\s+live|(?:add|leave|submit|write)\\s+${MY}(?:comment|review|rating)|comment$`),
// allow-any-unicode-next-line
words('veröffentlichen|publier|publicar|pubblica|publiceren|opublikuj|yayınla|опубликовать'), parts('发布|發佈|發布|发表|發表|投稿|公開する|게시|انشر|نشر|प्रकाशित')];

const SEND = [words('send(?:s|ing)?|send\\s+.*|submit(?:s|ting)?|submit\\s+.*|reply|forward\\s+(?:it|to|message|mail|e-?mail)|resend|invite|apply\\s+now|request\\s+(?:a\\s+)?(?:quote|call|refund)'),
// allow-any-unicode-next-line
words('senden|absenden|abschicken|einreichen|antworten|envoyer|soumettre|répondre|enviar|invia|verzenden|versturen|wyślij|gönder|отправить|ответить'), parts('发送|發送|送出|提交|回复|回覆|转发|轉寄|送信|提出|返信|보내기|전송|제출|답장|أرسل|ارسل|إرسال|ارسال|भेज|सबमिट')];

const ACCOUNT = [words(`(?:change|reset|update|save|set|edit)\\s+(?:.*\\s)?(?:password|passcode|e-?mail|phone|address|username|profile|account|settings|preferences|payment\\s+method|card)|sign\\s*up|register|create\\s+${MY}account|(?:enable|disable|turn\\s+(?:on|off))\\s+.*(?:factor|2fa|login|sign-?in|authentication)|log\\s*out\\s+(?:of\\s+)?(?:all|everywhere).*|(?:connect|link)\\s+${MY}account|(?:accept|agree)(?:\\s+.*)?\\s+(?:terms|conditions|agreement|contract).*|grant\\s+access|authori[sz]e`),
// allow-any-unicode-next-line
words('registrieren|konto erstellen|passwort ändern|s[\'’]inscrire|créer un compte|registrarse|crear cuenta|cadastrar|registrati|зарегистрироваться'), parts('注册|註冊|创建账户|创建账号|修改密码|更改密码|修改密碼|绑定|解绑|授权|授權|新規登録|会員登録|パスワードを変更|회원가입|비밀번호 변경')];

const LISTS: Readonly<Record<WebRisk, readonly RegExp[]>> = { pay_or_order: PAY, delete: DELETE, publish: PUBLISH, send: SEND, change_account: ACCOUNT };

/** The kind of a text by its words, the worst first. */
export function riskOfWords(text: string): WebRisk | undefined {
	const t = text.replace(/\s+/g, ' ').trim();
	return t ? WEB_RISK_IDS.find(id => LISTS[id].some(re => re.test(t))) : undefined;
}

/** Buttons whose name says nothing: then the page around them counts. */
// allow-any-unicode-next-line
const GENERIC = /^(?:ok(?:ay)?|yes|confirm|continue|proceed|next|done|finish|save|save changes|apply|update|submit|agree|i agree|accept|go|weiter|bestätigen|speichern|ja|continuer|confirmer|valider|enregistrer|oui|confirmar|continuar|guardar|salvar|sí|sim|conferma|continua|salva|确定|確定|确认|確認|继续|繼續|下一步|完成|保存|儲存|同意|はい|続ける|次へ|확인|계속|저장|)$/i;
// allow-any-unicode-next-line
const PAY_PLACE = /check-?out|payment|billing|purchase|place.?order|kasse|zahlung|paiement|pago|pagamento|оплат|支付|付款|结算|結算|结账|結帳|収银|お支払|결제/i;
// allow-any-unicode-next-line
const ACCOUNT_PLACE = /(?:^|[/\s._-])(?:my-?)?(?:account|settings|profile|preferences|security|privacy|konto|einstellungen|compte|paramètres|cuenta|ajustes|configuración|perfil)(?:$|[/\s._?#-])|账户|帳戶|账号|設定|设置|个人资料|アカウント|계정|설정/i;

/** ... names like "Yes, I am sure": then the text of the dialog counts. */
const YES_LIKE = /^(?:ok(?:ay)?|yes|sure|confirm|continue|proceed|go ahead|do it|i am sure|i[\'\u2019]m sure)\b(?!.*\b(?:shopping|browsing|reading|editing)\b)/i;
/** Buttons of a payment page that do not pay, although their name has no sign; every other one asks. */
const NOT_PAYING = /^(?:show|hide|view|see|read|more|less|edit|change|back|previous|close|cancel|open|menu|search|apply|add|help|copy|print|expand|collapse|increase|decrease|select|choose|sign in|log ?in|keep|no\b|[-+x\u00d7\u2212]$)/i;

/** What an address does, by its parts ("/order/42/cancel-order") and by "action=delete": whole parts only, "/how-to-delete-a-file" is an article. */
const OBJECT = '(?:[-_]?(?:my|the|all|now|it|account|user|profile|order|orders|subscription|membership|booking|item|items|post|comment|review|message|mail|email|file|photo|address|payment|purchase))*';
const ADDRESS: readonly (readonly [WebRisk, RegExp])[] = [
	['pay_or_order', new RegExp(`^(?:pay|buy|purchase|place[-_]?order|(?:create|submit|confirm|complete|finish)[-_]?(?:order|payment|purchase|booking)|subscribe|donate|charge|transfer|withdraw)${OBJECT}$`, 'i')],
	['delete', new RegExp(`^(?:delete|remove|destroy|erase|deactivate|unsubscribe|cancel[-_]?(?:order|subscription|membership|booking|account))${OBJECT}$`, 'i')],
	['publish', new RegExp(`^(?:publish|(?:post|add|create|submit)[-_]?(?:comment|review|post))${OBJECT}$`, 'i')],
	['send', new RegExp(`^(?:send|reply|invite)${OBJECT}$`, 'i')]
];

export function riskOfAddress(address: string): WebRisk | undefined {
	const url = URL.parse(address);
	if (!url) {
		return undefined;
	}
	const parts = [...url.pathname.split('/').map(p => p.replace(/\.(?:php|aspx?|jsp|do|html?)$/i, '')), ...['action', 'do', 'op', 'cmd'].map(k => url.searchParams.get(k) ?? '')];
	return ADDRESS.find(([, re]) => parts.some(p => re.test(p)))?.[0];
}

/**
 * What a request does that the page sends because of a step of the AI: [kind, method, address]. The address is its last part
 * that is no number ("/orders/7" is "orders"), or its whole path without the numbers.
 */
export const REQUEST_RISKS: readonly (readonly [WebRisk, string, string])[] = [
	// (a shop empties the cart itself after an order)
	['delete', '^DELETE$', '^(?!(?:cart|basket|sessions?)$)'],
	...ADDRESS.map(([id, re]): [WebRisk, string, string] => [id, '^(?:POST|PUT|PATCH)$', re.source]),
	['pay_or_order', '^(?:POST|PUT)$', '^(?:orders?|payments?|charges?|purchases?|subscriptions?|bookings?|donations?|transfers?)$'],
	['pay_or_order', '^(?:POST|PUT|PATCH)$', '(?:^|/)(?:orders?|checkouts?|payments?|purchases?|bookings?|carts?)/(?:confirm|complete|submit|finali[sz]e|place|pay)$'],
	['delete', '^(?:POST|PUT|PATCH)$', '(?:^|/)(?:orders?|subscriptions?|memberships?|bookings?|accounts?)/(?:cancel|close|deactivate)$'],
	['publish', '^POST$', '^(?:comments?|posts?|reviews?)$'],
	['send', '^POST$', '^(?:messages?|e?mails?|invitations?)$']
];

/** The parts of an address that are no numbers or ids. */
export const ID_PART = '^[0-9a-f-]*[0-9][0-9a-f-]*$';

export function riskOfRequest(method: string, address: string): WebRisk | undefined {
	const parts = (URL.parse(address)?.pathname ?? '').split('/').filter(p => p && !new RegExp(ID_PART, 'i').test(p));
	return REQUEST_RISKS.find(([, m, a]) => new RegExp(m).test(method) && [parts.at(-1) ?? '', parts.join('/')].some(p => new RegExp(a, 'i').test(p)))?.[0];
}

/** What the page says about the element a step is for (webPageScripts.ts reads it). */
export interface IWebElementFacts {
	/** A field that is written into, chosen from or ticked: clicking it changes nothing on the web site. */
	readonly isField: boolean;
	/** The names of the element on the page. */
	readonly names: readonly string[];
	/** It sends a form. */
	readonly submits: boolean;
	/** It works at once, without a button that sends it (a switch). */
	readonly atOnce?: boolean;
	readonly form?: { readonly card: boolean; readonly message: boolean; readonly search: boolean };
	/** A button, not a link that only opens a page. */
	readonly isButton?: boolean;
	/** The address of the form it sends, or of the link it is. */
	readonly goes?: string;
	/** ... the form is sent there with POST. */
	readonly posts?: boolean;
	/** Enter in a message field that is in no form. */
	readonly entersMessage?: boolean;
	/** The text of the dialog it is in. */
	readonly dialog?: string;
	/** The title and heading of the page. */
	readonly heading: string;
	readonly url: string;
}

/**
 * CI-348: "Email me a code", "Send verification code": the web site sends a code to the user himself, so that he can sign in.
 * The whole name must say that ("Send gift code", "Send code to a friend", "Submit code" are something else).
 */
const CODE_KIND = '(?:an?|the|my|your|new|another|me|us|you|verification|security|log-?in|sign-?in|one-?time|access|confirmation|authentication|e-?mail|sms|text|\\d-digit)';
const CODE_TO = '(?:(?:to|via|by|on|in)\\s+(?:(?:my|your|an?|the)\\s+)?(?:e-?mail|phone|mobile|sms|text|text message|whatsapp)(?:\\s+(?:address|number))?|to\\s+(?=\\S*[*\u2022])\\S+|again|now|instead)';
const OWN_CODE = [new RegExp(`^(?:(?:re-?)?send|e-?mail|text|sms|get|request|call)\\s+(?:${CODE_KIND}\\s+)*(?:code|passcode|otp)(?:\\s+${CODE_TO})*(?:\\s*\\(?\\d+\\s*s?\\)?)?$`, 'i'),
	// allow-any-unicode-next-line
	/^(?:重新|再次)?(?:发送|發送|获取|獲取|取得)(?:短信|簡訊|邮箱|邮件|郵件|手机|登录|登入)?(?:验证码|驗證碼|校验码|动态码)$/];

export function sendsOwnCode(f: IWebElementFacts): boolean {
	const names = f.names.map(n => n.replace(/\s+/g, ' ').trim()).filter(n => !!n);
	return !f.isField && !f.form?.card && !f.form?.message && names.length > 0 && names.every(n => OWN_CODE.some(re => re.test(n)));
}

/** CI-354: "Sign in", "Log in with a code", "Verify": signing in costs nothing and changes nothing (creating an account does). The whole name must say that. */
const SIGN_IN = [/^(?:sign|log)[- ]?(?:in|on|out|off)(?:\s+(?:now|again|here|securely|with\s+.*|using\s+.*|to\s+(?:my|your|the)\s+account))?$/i, /^(?:verify|confirm|submit|enter|check)(?:\s+(?:(?:the|my|your)\s+)?(?:\d-digit\s+)?(?:verification\s+|security\s+|one-?time\s+|log-?in\s+|sign-?in\s+)?(?:code|otp|passcode))$/i, /^(?:verify|(?:verify|continue|confirm)\s+(?:and|&)\s+(?:sign|log)[- ]?in)$/i, /^continue with (?:google|apple|microsoft|facebook|github|e-?mail|phone|a code|password)$/i,
	// allow-any-unicode-next-line
	/^(?:立即|马上|确认|確認|使用.{1,12})?\s*(?:登\s*[录入錄]|退出登录|登出)$/, /^(?:提交|确认|確認|验证|驗證|校验)(?:验证码|驗證碼)?并?(?:登录|登入)?$/, /^(?:anmelden|einloggen|abmelden|se connecter|connexion|se déconnecter|iniciar sesión|cerrar sesión|entrar|accedi|inloggen|войти|выйти|ログイン|サインイン|ログアウト|로그인|로그아웃)$/i];
/** Buttons such as "Continue" count as signing in only when the page says that it is for that. */
// allow-any-unicode-next-line
const SIGN_IN_PLACE = /\b(?:sign|log)[- ]?in\b|登录|登入|ログイン|로그인/i;

export function signsIn(f: IWebElementFacts): boolean {
	const names = f.names.map(n => n.replace(/\s+/g, ' ').trim()).filter(n => !!n);
	if (f.isField || f.form?.card || f.form?.message || !names.length) {
		return false;
	}
	// allow-any-unicode-next-line
	return names.every(n => SIGN_IN.some(re => re.test(n)) && (!/^(?:提交|确认|確認|验证|驗證|校验|verify|(?:submit|confirm|enter|check)(?: (?:the|my|your))? (?:code|otp|passcode))$/i.test(n) || SIGN_IN_PLACE.test(f.heading))
		// allow-any-unicode-next-line
		|| /^(?:continue|next|submit|继续|繼續|下一步)$/i.test(n) && SIGN_IN_PLACE.test(f.heading) && !PAY_PLACE.test(f.heading) && !PAY_PLACE.test(URL.parse(f.url)?.pathname ?? ''));
}

/** Whether a step asks, and why. `ai`: what the AI says about it. */
export function webRiskOf(f: IWebElementFacts, ai: { readonly does?: string; readonly element?: string } = {}): WebRisk | undefined {
	const risk = anyRiskOf(f, ai);
	if ((risk === 'send' || risk === 'change_account') && signsIn(f)) {
		return undefined;
	}
	return risk && (risk === 'send' || (risk === 'change_account' && ai.does !== risk)) && sendsOwnCode(f) ? undefined : risk;
}

function anyRiskOf(f: IWebElementFacts, ai: { readonly does?: string; readonly element?: string }): WebRisk | undefined {
	const said = WEB_RISK_IDS.find(id => id === ai.does);
	if (said) {
		return said;
	}
	const path = URL.parse(f.url)?.pathname ?? '';
	const onAccount = ACCOUNT_PLACE.test(path) || ACCOUNT_PLACE.test(f.heading);
	if (f.isField) {
		return f.atOnce && onAccount ? 'change_account' : undefined;
	}
	const named = f.names.map(riskOfWords).find(r => !!r);
	if (named && !(named === 'send' && f.form?.search)) {
		return named;
	}
	const goes = f.goes && !f.form?.search ? riskOfAddress(f.goes) ?? (f.posts ? riskOfRequest('POST', f.goes) : undefined) : undefined;
	if (goes) {
		return goes;
	}
	if (f.form?.card) {
		return 'pay_or_order';
	}
	const generic = f.names.every(n => GENERIC.test(n.trim()));
	// "Yes" in "Delete this address?"
	const around = f.dialog && (generic || f.names.some(n => YES_LIKE.test(n.trim()))) ? riskOfWords(f.dialog) : undefined;
	if (around) {
		return around;
	}
	// a "Continue" of the payment page, and every button there whose name does not say that it is harmless
	if ((generic || ((f.submits || f.isButton) && !f.form?.search && !f.names.some(n => NOT_PAYING.test(n.trim())))) && (PAY_PLACE.test(path) || PAY_PLACE.test(f.heading))) {
		return 'pay_or_order';
	}
	if (f.entersMessage || (f.submits && f.form?.message)) {
		return 'send';
	}
	if ((f.submits || generic) && !f.form?.search && onAccount) {
		return 'change_account';
	}
	return riskOfWords(ai.element ?? '');
}

/** The message box of a page ("Delete your account for ever?"): OK is a step like any other. */
export function dialogRiskOf(message: string): WebRisk | undefined {
	return riskOfWords(message);
}

/** Names of fields only a person fills in, for the script that runs in the page. */
// allow-any-unicode-next-line
export const SECRET_FIELD_WORDS = 'pass[ ._-]?(?:word|code|phrase|wort)|passwd|\\bpwd\\b|kennwort|wachtwoord|contrase|senha|mot de passe|\\bclave\\b|şifre|\\bpin\\b(?!.*(?:zip|postal))|one[- ]?time|\\botp\\b|\\b2fa\\b|verification code|security code|auth(?:entication|enticator)? code|\\bcvv|\\bcvc|\\bcsc\\b|card ?(?:number|no\\b)|\\bcc (?:number|num|csc|cvc|cvv|exp)|\\bcard ?(?:code|expir)|credit ?card|debit ?card|\\biban\\b|account ?number|routing ?number|sort ?code|seed phrase|recovery (?:phrase|code|key)|(?:api|secret|private|access) ?(?:key|token)|social security|\\bssn\\b|kartennummer|prüfnummer|sicherheitscode|numéro de (?:la )?carte|número de (?:la )?tarjeta|número do cartão|numero (?:della )?carta|парол|номер карты|код подтверждения|密码|密碼|口令|验证码|驗證碼|校验码|动态码|安全码|卡号|卡號|身份证号|私钥|助记词|パスワード|暗証|認証コード|確認コード|カード番号|セキュリティコード|비밀번호|암호|인증번호|카드 ?번호|كلمة المرور|كلمة السر|رقم البطاقة|رمز التحقق|पासवर्ड|कार्ड नंबर|ओटीपी';

/** ... the number of a card: with such a field a form pays. */
// allow-any-unicode-next-line
export const CARD_FIELD_WORDS = 'card ?(?:number|no\\b)|\\bcvc|\\bcvv|卡号|卡號|カード番号|카드 ?번호';
/** ... until when the card is good (only looked for beside a card number). */
// allow-any-unicode-next-line
export const EXPIRY_FIELD_WORDS = 'expir|valid (?:thru|until)|\\bmm ?/ ?y|\\bexp\\b|有效期|有効期限|만료';
/** The one field of a form that only searches. */
// allow-any-unicode-next-line
export const SEARCH_FIELD_WORDS = 'search|\\bq\\b|query|搜索|搜尋|検索|검색';
