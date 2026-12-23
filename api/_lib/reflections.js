"use strict";

/* ====================================================================
   Reflexiones de lunes y viernes del CRM (uso interno).

   104 original texts: 52 pairs of [Monday, Friday]. Monday texts open the
   week and Friday texts close it. Each week uses the next pair, so a text
   only comes back after 52 weeks and leap years need no special case.
   Written for this project; not quoted or adapted from any book.

   To edit the library: 25 to 50 words per text, addressed as "tú",
   without words that assume the reader's gender
   (tests/reflection.test.js checks the count, length and duplicates).
   ==================================================================== */

const PAIRS = [
  [
    "La semana todavía no tiene forma, y eso es una buena noticia. Elige una sola cosa que de verdad importe y dale tu mejor hora. Lo demás encontrará su lugar alrededor de esa decisión.",
    "Antes de cerrar la semana, vuelve un momento a algo que salió bien. No tiene que ser grande. Reconocerlo con calma es una forma de decirte que tu esfuerzo deja huella, aunque nadie lo haya comentado.",
  ],
  [
    "Hay días en que la confianza llega después de empezar, no antes. Da el primer paso con lo que sabes hoy. La claridad que buscas suele estar un poco más adelante, esperando a que te muevas.",
    "Piensa en alguien que te facilitó el trabajo estos días. Un gracias sincero, dicho sin prisa, cuesta muy poco y puede quedarse con esa persona mucho más tiempo del que imaginas.",
  ],
  [
    "Tu atención es uno de los regalos más valiosos que puedes ofrecer. Cuando escuches a alguien hoy, hazlo por completo. Muchas buenas relaciones comienzan en ese instante en que una persona se siente comprendida.",
    "No todo lo que sembraste esta semana se ve todavía. Hay conversaciones que maduran en silencio y vuelven cuando menos lo esperas. Descansa sabiendo que lo hecho con cuidado sigue trabajando por ti.",
  ],
  [
    "Comienza con amabilidad hacia ti. La forma en que te hablas por la mañana acompaña cada tarea del día. Elige palabras que te den espacio para aprender, para intentarlo y para volver a intentarlo.",
    "Terminar la semana con algo pendiente no significa haber fallado. Significa que tu trabajo está vivo. Anota lo que sigue, suéltalo por unas horas y permite que el descanso también haga su parte.",
  ],
  [
    "La disciplina puede ser tranquila. A veces se parece a ordenar la mesa, responder con cuidado o cumplir una promesa pequeña. Esos gestos, repetidos sin ruido, terminan contando una historia muy clara sobre ti.",
    "Mira cuánto sabes hoy que hace un año no sabías. Ese camino se construyó en días corrientes como este. Date permiso para sentir orgullo, sin compararlo con el recorrido de nadie más.",
  ],
  [
    "Hoy puedes elegir desde dónde miras lo que ocurre. Una dificultad también trae información, y una pausa puede mostrarte otra salida. Respira, observa con curiosidad y permite que la respuesta llegue sin apuro.",
    "La gratitud no niega lo difícil; simplemente le hace compañía a lo bueno. Busca tres momentos de esta semana que quisieras conservar. Quizás descubras que hubo más luz de la que recordabas.",
  ],
  [
    "Hay una serenidad especial en saber para qué haces las cosas. Recuerda hoy ese motivo, aunque sea por un minuto. Cuando el propósito está cerca, hasta la tarea más sencilla adquiere otro peso.",
    "Quizás esta semana cambiaste de opinión, corregiste un detalle o pediste ayuda. Todo eso también es avanzar. Crecer rara vez se siente solemne; casi siempre se parece a un pequeño ajuste hecho a tiempo.",
  ],
  [
    "No necesitas tener resuelto el mes entero para vivir bien este lunes. Basta con cuidar el tramo que tienes delante. La tranquilidad aparece cuando dejas de cargar hoy con lo que pertenece a otro día.",
    "Guarda un poco de energía para las personas que te esperan fuera del trabajo. Ellas también forman parte de lo que construyes. Llegar con presencia al final del día es un logro silencioso y hermoso.",
  ],
  [
    "Tu manera de hacer las cosas tiene un sello propio. No hace falta imitar la voz de nadie para inspirar confianza. Hoy, habla con sencillez y deja que tu autenticidad abra las puertas que correspondan.",
    "Un no recibido esta semana no define tu valor ni lo que viene. A veces solo indica otro momento u otra persona. Quédate con lo aprendido y deja ir el resto con ligereza.",
  ],
  [
    "Lo que decides mirar crece en tu día. Si buscas señales de avance, comenzarás a encontrarlas en lugares discretos: una respuesta amable, una idea más clara, una conversación que por fin encontró su tono.",
    "Haz una pausa y nota lo que ya funciona en tu vida. Hay personas, hábitos y oportunidades que alguna vez deseaste y hoy te acompañan. Agradecerlas es una manera de volver a elegirlas.",
  ],
  [
    "Empezar de nuevo es un privilegio que cada semana ofrece sin pedir explicaciones. Lo que no salió antes puede servirte de mapa. Toma lo útil, deja la culpa y camina con pasos más ligeros.",
    "El descanso no es un premio que debas ganarte. Es parte del ritmo que hace posible todo lo demás. Permite que estas próximas horas te devuelvan claridad, buen humor y ganas de volver.",
  ],
  [
    "La paciencia no es esperar con los brazos cruzados. Es seguir cuidando lo importante mientras el resultado toma forma. Hoy puedes avanzar sin forzar nada y confiar en el valor de lo constante.",
    "Quizás alguien recuerde esta semana por una frase tuya, por tu calma o por la forma en que resolviste algo. Tu influencia es más amplia de lo que alcanzas a ver, y nace de gestos sencillos.",
  ],
  [
    "Pregúntate cómo quieres sentirte al terminar el día y deja que esa respuesta guíe tus decisiones. La intención no controla lo que ocurre, pero le da una dirección amable a cada cosa que eliges.",
    "Celebra también lo que decidiste no hacer. Decir que no con respeto, cuidar tu tiempo o esperar un mejor momento requiere madurez. Hay semanas en que la mejor decisión fue dejar un espacio libre.",
  ],
  [
    "Una conversación honesta puede cambiar el rumbo de un día. Hoy, di lo que piensas con cuidado y pregunta lo que no sabes. La claridad ofrecida con respeto es una forma de generosidad.",
    "Mira hacia atrás sin juzgar. Hubo momentos ágiles y otros más lentos, y todos formaron parte del recorrido. Lo valioso es que estuviste ahí, atendiendo lo que tocaba con lo que tenías disponible.",
  ],
  [
    "Tu experiencia ya contiene más respuestas de las que imaginas. Antes de dudar, recuerda una ocasión en que resolviste algo que parecía enredado. Esa misma capacidad te acompaña hoy, intacta y un poco más sabia.",
    "Deja que este viernes tenga un cierre de verdad. Ordena una cosa, agradece otra y despídete de la semana con calma. Los finales cuidados hacen que los comienzos lleguen con mejor ánimo.",
  ],
  [
    "Hay belleza en hacer bien algo que quizás nadie note. Ese cuidado te pertenece y te va formando por dentro. Hoy, elige un detalle y trátalo como si fuera el centro de todo.",
    "La alegría también cabe en un día de trabajo. Puede estar en una broma compartida, un café sin prisa o una tarea bien terminada. Recógela antes de irte; es una excelente compañía para el fin de semana.",
  ],
  [
    "La mente se aclara cuando le das menos cosas que sostener. Escribe lo que te preocupa, separa lo que depende de ti y comienza por ahí. Lo restante puede esperar sin robarte la calma.",
    "Cada persona con la que hablaste estos días llevaba su propia historia. Si le ofreciste paciencia, un oído atento o una respuesta clara, dejaste algo bueno en su camino. Eso también cuenta como resultado.",
  ],
  [
    "Permítete imaginar que las cosas salen bien. No para exigirle nada al futuro, sino para reconocerlo cuando empiece a acercarse. Una mirada esperanzada nota puertas que el temor suele pasar por alto.",
    "Has sostenido más de lo que se ve desde fuera. Date hoy un reconocimiento sincero, sin adornos ni condiciones. A veces basta con una respiración profunda y una frase breve: lo hice con honestidad.",
  ],
  [
    "Lo nuevo casi siempre se siente torpe al principio. Es normal. Date el tiempo de practicar sin exigirte elegancia inmediata. Un día harás con naturalidad aquello que esta mañana todavía te pide concentración.",
    "Si algo te dejó inquietud esta semana, míralo con la ternura que tendrías hacia una buena amistad. Seguramente le recordarías todo lo que hizo bien. Tú también mereces ese mismo trato.",
  ],
  [
    "El entusiasmo no siempre hace ruido. A veces es una curiosidad tranquila que te invita a mirar mejor. Síguela hoy: puede llevarte a una pregunta interesante, y una buena pregunta cambia muchas conversaciones.",
    "Lo que hoy parece rutina alguna vez fue un reto para ti. Aprendiste, ajustaste y seguiste. Reconoce esa evolución antes de pensar en la próxima meta; el camino recorrido también merece una mirada.",
  ],
  [
    "Puedes tener ambición y calma al mismo tiempo. Una marca el rumbo; la otra cuida la forma de caminar. Hoy, permite que ambas se sienten a la misma mesa y tomen juntas las decisiones.",
    "Cierra los ojos un segundo y piensa en un lugar donde te sientas en paz. Algo de esa quietud puede acompañarte ahora. Llévala contigo al salir y deja que marque el tono de tu descanso.",
  ],
  [
    "Las relaciones se construyen con pequeñas pruebas de confianza: llegar a tiempo, recordar un nombre, cumplir lo dicho. Hoy tendrás varias ocasiones de hacerlo. Ninguna parecerá importante, y sin embargo todas lo serán.",
    "La semana te mostró algo, aunque todavía no sepas nombrarlo. Dale tiempo. Muchas lecciones llegan primero como sensación y solo después se vuelven palabras. Descansa; lo que aprendiste ya va contigo.",
  ],
  [
    "Habrá interrupciones, y aun así este puede ser un buen día. La flexibilidad es una fuerza discreta: permite cambiar de plan sin perder el rumbo. Vuelve a lo importante cada vez que haga falta.",
    "Agradece también a la persona que fuiste hace unos años. Tomó decisiones con lo que sabía y te trajo hasta aquí. Hay cariño en mirar esa historia completa, con sus aciertos y sus rodeos.",
  ],
  [
    "Tu palabra tiene peso cuando nace de la calma. Antes de responder hoy, concédete un instante. En ese pequeño espacio aparece casi siempre una respuesta más clara, más justa y más parecida a ti.",
    "Mereces disfrutar lo que has logrado sin correr de inmediato hacia lo siguiente. Quédate un momento en esa satisfacción. Saborear un avance ayuda a recordar por qué vale la pena seguir construyendo.",
  ],
  [
    "Una meta grande se vuelve cercana cuando la conviertes en un gesto concreto. Pregúntate qué puedes hacer en la próxima hora y comienza por ahí. La distancia se acorta con pasos que caben en el día.",
    "Quizás no todo salió como lo pensaste, pero algo salió mejor de lo que esperabas. Búscalo. Las sorpresas agradables suelen esconderse detrás de los planes que cambiaron, y merecen un lugar en tu memoria.",
  ],
  [
    "Rodéate hoy de ideas que te hagan bien. Lo que lees, escuchas y repites va creando el clima interior desde el que trabajas. Elige con cariño aquello que dejas entrar en tu mañana.",
    "Hay un tipo de éxito que se mide en tranquilidad: haber actuado con respeto, haber dicho la verdad, haber cuidado a alguien. Si esta semana tuvo algo de eso, ya guarda un buen motivo para sonreír.",
  ],
  [
    "Pedir ayuda no resta mérito; suma miradas. Si algo se siente pesado hoy, compártelo con alguien de confianza. Las mejores soluciones suelen nacer cuando dos personas observan el mismo problema desde lugares distintos.",
    "Deja espacio para no hacer nada durante un rato. En esos momentos sin propósito la mente ordena, conecta y se renueva. Volverás con ideas que ningún esfuerzo adicional habría podido traerte hoy.",
  ],
  [
    "El orden exterior puede ayudarte a encontrar el interior. Despeja un rincón, cierra lo que no usas y comienza con una sola cosa a la vista. La concentración agradece los espacios donde puede respirar.",
    "Recuerda una buena noticia de estos días y compártela con alguien que se alegre contigo. Las alegrías crecen cuando se cuentan, y quien te escucha también se lleva un poco de esa luz.",
  ],
  [
    "Confiar en ti no significa tener siempre la razón. Significa saber que podrás aprender, corregir y continuar. Con esa seguridad tranquila, hoy puedes decidir sin esperar a que desaparezcan todas las dudas.",
    "El trabajo es una parte de tu vida, no su medida. También eres tus conversaciones, tus gustos, tus afectos. Este fin de semana, dale tiempo a alguna de esas partes que esperan con paciencia.",
  ],
  [
    "Cada mañana llega con una pregunta implícita: ¿qué quieres cuidar hoy? Puede ser una relación, una idea o tu propia paz. Nombrarlo al comenzar te ayudará a reconocer lo esencial cuando aparezca el ruido.",
    "Hay esfuerzos que solo tú conoces: la paciencia que tuviste, la preocupación que supiste llevar, el cuidado que pusiste. No necesitan público para tener valor. Hoy puedes agradecértelos en silencio.",
  ],
  [
    "Las personas perciben cuando algo se hace con interés verdadero. No hace falta decir mucho; se nota en una pregunta oportuna o en un seguimiento atento. Lleva hoy esa clase de presencia a lo que hagas.",
    "Perdona el error pequeño que todavía das vueltas en la cabeza. Ya te enseñó lo que tenía que enseñarte. Seguir cargándolo no lo mejora, y soltarlo te deja las manos libres para lo que viene.",
  ],
  [
    "Hoy no tienes que demostrar nada. Puedes dedicarte simplemente a hacer bien lo que tienes delante. Cuando desaparece la necesidad de impresionar, queda mucho más espacio para crear, escuchar y disfrutar el proceso.",
    "Piensa en esta semana como una página ya escrita. Tiene líneas firmes y alguna tachadura, como todas las páginas honestas. Pásala con gratitud; la siguiente todavía está en blanco y no tiene prisa.",
  ],
  [
    "La constancia tiene un poder amable. No pide días perfectos, solo que regreses. Si ayer te distrajiste, hoy puedes volver sin reproches. Cada regreso fortalece el camino tanto como cada jornada impecable.",
    "Observa quién te hace bien y procura tener cerca a esas personas. Una llamada breve o una comida compartida pueden devolverte más energía que muchas horas de sueño. El afecto también es una forma de descanso.",
  ],
  [
    "Tal vez hoy aparezca una oportunidad vestida de tarea sencilla. Trátala con interés y averigua un poco más. Algunas de las mejores historias comienzan con alguien que decidió no pasar de largo.",
    "Haber llegado hasta aquí con integridad vale más que haber llegado rápido. Los atajos se olvidan; la confianza que inspiras permanece. Termina la semana con la tranquilidad de quien puede mirar atrás con respeto.",
  ],
  [
    "Trata tus ideas con respeto, incluso las que todavía están incompletas. Escríbelas, dales unos días y vuelve a mirarlas. Una intuición modesta puede convertirse en algo valioso cuando encuentra tiempo y buena compañía.",
    "Agradecer lo cotidiano cambia la textura de los días. El agua fresca, una voz conocida, la luz de la tarde: nada de eso es poca cosa. Este fin de semana, mira de cerca lo sencillo.",
  ],
  [
    "Cuando algo parezca demasiado grande, acércate. De lejos las tareas se ven como montañas; de cerca muestran escalones. Encuentra el primero, apoya el pie con calma y deja que el cuerpo recuerde cómo se sube.",
    "Lo que hiciste con cariño nunca es tiempo perdido, aunque el resultado haya sido distinto. Queda en tu manera de trabajar y en quien lo recibió. Hay frutos que toman formas que no habías previsto.",
  ],
  [
    "Tu energía es limitada y valiosa. Colócala donde pueda dar vida a algo, no donde solo se consuma. Elegir bien tus batallas te permitirá llegar a la tarde con ánimo y no solo con tareas tachadas.",
    "Si esta semana sentiste cansancio, no lo tomes como debilidad. Es tu cuerpo pidiendo una pausa con toda honestidad. Escúchalo con cariño; cuidar tu fuerza es una decisión tan inteligente como usarla.",
  ],
  [
    "La seguridad se construye cumpliendo pequeños acuerdos contigo. Elige uno para hoy, algo alcanzable, y hónralo. Al caer la tarde tendrás una razón más para confiar en tu propia palabra.",
    "Detente a mirar el conjunto. Las tareas sueltas de estos días forman parte de algo más amplio que vas dibujando con paciencia. Desde un poco más lejos, el dibujo empieza a verse con claridad.",
  ],
  [
    "Hay valentía en mantener la suavidad en un día exigente. Responder con calma, sonreír de verdad o conceder el beneficio de la duda no te resta autoridad. Al contrario, hace que tu presencia se recuerde.",
    "No midas esta semana solo por lo que terminaste. Mídela también por cómo trataste a los demás y a ti. Hay avances que no aparecen en ninguna lista y sostienen todo lo que hacemos.",
  ],
  [
    "Vuelve hoy a la mirada de quien aprende. Pregunta algo que normalmente darías por sabido y escucha sin preparar tu respuesta. La curiosidad refresca incluso los lugares que creías conocer de memoria.",
    "Dale las gracias a tu cuerpo por acompañarte estos días. Te llevó, te sostuvo y te avisó cuando necesitaba algo. Regálale descanso, buena comida y un paseo sin destino. Lo recibirá con alegría.",
  ],
  [
    "El futuro se conversa en presente. Cada decisión de hoy le cuenta algo sobre lo que deseas. No hace falta decirlo todo de una vez; basta una frase clara y la disposición de continuar mañana.",
    "Quizás alguien confió en ti esta semana y no llegó a decírtelo. La confianza suele expresarse así, volviendo, preguntando, contando contigo. Reconoce ese gesto silencioso y permite que te dé un poco de alegría.",
  ],
  [
    "Haz sitio para lo que esperas. Un calendario sin respiros o una mente saturada dejan poco lugar a lo nuevo. Libera hoy media hora y descubre qué aparece cuando algo tiene espacio para llegar.",
    "Terminar también es un arte. Agradece, ordena, despídete. Cuando le das un buen final a una etapa pequeña, aprendes a cerrar las grandes con la misma serenidad. Que este viernes sea una buena práctica.",
  ],
  [
    "Tus valores son una brújula discreta. Cuando dudes entre dos caminos, pregúntate cuál podrías explicar mañana con tranquilidad. Esa respuesta no siempre es la más cómoda, pero suele ser la que mejor envejece.",
    "Regálate una conversación sin pantallas ni pendientes. Mirar a alguien a los ojos y tener tiempo de sobra es un lujo que está a tu alcance. Quizás sea lo más valioso que hagas hoy.",
  ],
  [
    "El buen ánimo también se prepara. Una canción, una caminata corta o un mensaje a alguien querido pueden cambiar el color de la mañana. Date hoy ese pequeño impulso antes de abrir la próxima tarea.",
    "Si pudieras conservar una sola escena de esta semana, ¿cuál sería? Quédate con ella un instante. Esas imágenes sencillas son las que, con los años, le dan sentido a todo lo demás.",
  ],
  [
    "No hay prisa en convertirte en quien quieres ser. Hoy puedes parecerte un poco más a esa persona en un solo gesto. Con eso basta para que el día tenga dirección y buen sentido.",
    "Suelta por hoy la necesidad de entenderlo todo. Algunas respuestas llegan mientras cocinas, caminas o ríes con alguien. Confía en ese trabajo invisible y permite que el fin de semana te encuentre con ligereza.",
  ],
  [
    "Hablar bien de los demás cuando no están presentes crea un ambiente en el que todos respiran mejor. Hoy, menciona una cualidad de alguien de tu equipo. Es una inversión pequeña con un efecto duradero.",
    "Has cambiado de maneras que quizás no notas. Respondes con más calma, eliges mejor, vuelves antes a tu centro. Ese crecimiento no hace anuncios. Hoy puedes ser quien lo vea y lo agradezca.",
  ],
  [
    "Piensa en el trabajo de hoy como una conversación con alguien a quien aprecias. Tendrías paciencia, buscarías las palabras justas y cuidarías el final. Esa misma actitud transforma cualquier tarea, incluso la más repetida.",
    "Hay semanas de avanzar y semanas de sostener. Las dos son necesarias. Si esta fue de las segundas, reconoce la fortaleza que hubo en permanecer, cuidar lo que ya existe y mantener la calma.",
  ],
  [
    "La abundancia comienza muchas veces en la manera de mirar. Haz hoy un breve inventario de lo que tienes a favor: habilidades, personas, experiencia, salud. Trabajar desde ahí se siente muy distinto a trabajar desde la falta.",
    "Permite que alguien cuide de ti este fin de semana, aunque sea en algo pequeño. Recibir también requiere práctica. Quien suele estar pendiente de los demás merece, de vez en cuando, dejarse acompañar.",
  ],
  [
    "Un plan sencillo que puedas seguir vale más que uno brillante que te agote. Simplifica hoy un paso, una frase o una reunión. La sencillez bien pensada es una forma de respeto por tu tiempo y el ajeno.",
    "Mira tus manos y piensa en todo lo que hicieron estos días. Escribieron, saludaron, resolvieron. Hay dignidad en el trabajo de cada jornada. Que ahora les toque sostener algo que simplemente disfrutes.",
  ],
  [
    "Cuando una puerta no se abra, observa sin apuro. Quizás haya otra entrada, otro horario u otra forma de tocar. La creatividad florece cuando cambias la pregunta y mantienes la buena disposición.",
    "El fin de semana no tiene que ser productivo para ser valioso. Puede oler a café, sonar a música y no llevar a ninguna parte. A veces la vida ocurre justo en esos ratos sin plan.",
  ],
  [
    "Ofrece hoy tu mejor versión disponible, no una versión perfecta. Hay días de mucha luz y otros más tenues, y en ambos puedes aportar algo verdadero. La honestidad con tu propio ritmo también es excelencia.",
    "Lo que das con sinceridad encuentra la manera de volver, a veces con otro nombre y otro rostro. No lleves la cuenta. Termina esta semana con la tranquilidad de haber ofrecido algo bueno.",
  ],
  [
    "Mira este comienzo como quien abre una ventana. Entra aire nuevo, aunque la habitación sea la misma. Con esa frescura, una tarea conocida puede mostrarte algo distinto y una persona de siempre puede sorprenderte.",
    "Has recorrido muchas semanas para llegar a esta. Algunas pesaron, otras volaron, y de todas quedó algo en ti. Agradece el trayecto completo y sigue con confianza: lo que has aprendido viaja contigo.",
  ],
];

const TOTAL = PAIRS.length * 2;

/* Calendar day in America/Santo_Domingo for an instant. */
function localDay(ms) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Santo_Domingo", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(ms));
  const p = {};
  parts.forEach((x) => { p[x.type] = x.value; });
  return p.year + "-" + p.month + "-" + p.day;
}

/* { date, eligible, index } for an instant. index is the position of the
   day's text (0..103); null on days without a reflection. */
function forInstant(ms) {
  const date = localDay(ms);
  const dayNumber = Date.parse(date + "T00:00:00Z") / 86400000;
  const sinceMonday = dayNumber - 4; // 1970-01-05 was a Monday
  const weekday = ((sinceMonday % 7) + 7) % 7; // 0 = Monday
  if (weekday !== 0 && weekday !== 4) return { date, eligible: false, index: null };
  const week = Math.floor(sinceMonday / 7) % PAIRS.length;
  return { date, eligible: true, index: week * 2 + (weekday === 4 ? 1 : 0) };
}

function textAt(index) {
  return PAIRS[Math.floor(index / 2)][index % 2];
}

module.exports = { TOTAL, localDay, forInstant, textAt };
