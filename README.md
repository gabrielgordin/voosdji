# Voos DJI → KML

App web (PWA) para iPhone que lê os registros de voo da DJI (`DJIFlightRecord_*.txt`) e gera:

- **KML** com a trajetória colorida por altura ou velocidade, pontos com seta de sentido e ficha de dados (hora, altura, velocidade horizontal e vertical, sentido do deslocamento, proa, inclinação da câmera, distância da decolagem, bateria), marcadores de **fotos** e de **vídeos** (início, fim e trecho gravado), decolagem e fim do voo;
- **GeoJSON** com as mesmas cores (Guru Maps, geojson.io);
- **Planilha CSV** (separador `;`, abre direto no Excel em português) com um registro por segundo e todas as fotos.

Funciona com logs antigos (DJI GO 4, versões até 12) e novos criptografados (DJI Fly, versão 13+). A leitura é feita no próprio iPhone; nada é enviado a terceiros, exceto o pedido da chave do voo à DJI (logs 13+) e a consulta de elevação do terreno (Open-Meteo, opcional).

## Estrutura

```
docs/            o app (publicado pelo GitHub Pages)
worker/worker.js repassador para a API de chaves da DJI (Cloudflare)
```

## Instalação (uma vez só)

### 1. API key da DJI (gratuita)
1. Entre em https://developer.dji.com/user (crie a conta de desenvolvedor, se ainda não tiver).
2. **CREATE APP** → App Type: **Open API**; preencha nome, categoria e descrição.
3. Ative o app pelo link que chega no e-mail.
4. Na página do app, copie a **SDK key** — é a API key.

### 2. Repassador na Cloudflare (gratuito)
1. Crie conta em https://dash.cloudflare.com → **Workers & Pages** → **Create** → **Create Worker**.
2. Nome sugerido: `dji-keychain` → **Deploy** → **Edit code**.
3. Apague o código de exemplo, cole o conteúdo de `worker/worker.js` e clique **Deploy**.
4. Em **Settings → Variables and Secrets**:
   - `DJI_API_KEY` — tipo **Secret** — a SDK key do passo 1;
   - `ALLOWED_ORIGINS` — tipo **Text** — `https://gabrielgordin.github.io`
5. Anote o endereço do Worker (ex.: `https://dji-keychain.SEU-USUARIO.workers.dev`). Abrindo esse endereço no navegador deve aparecer “Use POST. Repassador de chaves DJI funcionando.”

A API key fica só na Cloudflare, nunca no app nem no GitHub.

### 3. Publicar o app no GitHub Pages
1. Crie o repositório `gabrielgordin/voosdji` e envie estes arquivos.
2. **Settings → Pages** → Source: **Deploy from a branch** → Branch `main`, pasta **/docs** → Save.
3. Em 1–2 minutos o app estará em `https://gabrielgordin.github.io/voosdji/`.

### 4. Instalar no iPhone
1. Abra o endereço no **Safari** → botão Compartilhar → **Adicionar à Tela de Início**.
2. Abra o app → ⚙︎ → cole o endereço do Worker → Salvar.

## Uso
1. **Abrir pasta FlightRecords** → no app Arquivos, entre em *Neste iPhone › DJI Fly* (drones antigos: *DJI GO 4*), toque na pasta *FlightRecords* e em **Abrir** (iOS 18.4+). O app lista todos os voos, ignora logs sem voo e processa sozinho os que ainda não foram processados neste aparelho. Também dá para escolher arquivos avulsos.
2. O app mostra mapa, resumo e lista de fotos e vídeos com horário — útil para casar com as fotos (a hora da foto no EXIF é a mesma).
3. **Compartilhar KML** abre a folha de compartilhamento (Google Earth, Guru Maps, WhatsApp, Arquivos…). Com mais de um voo aparece **KML com todos**.

Logs criptografados precisam de internet **só na primeira leitura** de cada voo; a chave fica guardada no aparelho e depois tudo funciona offline. Os mapas de fundo já vistos também ficam guardados.

### Fotos e vídeos no mapa (KMZ)
Depois de ler os voos, toque em **Adicionar fotos e vídeos da galeria** e escolha as fotos e vídeos do dia (pode ser o álbum inteiro: o que não for desses voos é ignorado). No seletor de Fotos, em **Opções**, deixe a **Localização** ligada e o tamanho **Original/Real**, se aparecer.

O app casa cada arquivo com o disparo ou a gravação registrada no log:
1. pelo horário gravado no arquivo, descobrindo sozinho a defasagem de fuso (a DJI grava hora local nas fotos e, conforme o modelo, UTC ou hora local nos vídeos);
2. sem horário no arquivo, pela ordem dos nomes (DJI_0001, DJI_0002…), só quando a quantidade bate com a de disparos;
3. no que sobrar, pelo ponto da trajetória no mesmo horário ou pelo GPS gravado na própria foto.

**Compartilhar KMZ com fotos** gera um `.kmz` (KML compactado com as imagens): no mapa, cada foto aparece como miniatura no ponto do disparo; ao tocar, abre a foto (reduzida a 1600 px) com altura, velocidade, sentido e inclinação da câmera. Vídeos aparecem com um quadro do vídeo e o nome do arquivo (o vídeo em si não vai dentro do KMZ). Abre no Google Earth e no Guru Maps.

### Coordenadas UTM (SIRGAS 2000)
Todos os pontos, fotos e vídeos recebem coordenadas planas E/N em SIRGAS 2000 / UTM, na zona do ponto de decolagem (Uberlândia: 22S, EPSG 31982; Tapira/Araxá: 23S, EPSG 31983). Aparecem nas fichas do mapa e do KML, na planilha CSV, no GeoJSON e no relatório.

### Área fotografada
Para cada foto, o app projeta no terreno o retângulo que a câmera enxergou (altura, inclinação e direção da câmera, ângulo de visão do modelo ou da focal do EXIF), supondo terreno plano no nível da decolagem. Mostra a área de cada foto, a área total coberta em hectares e a sobreposição. A área total usa as fotos verticais ou quase verticais (câmera a −45° ou mais para baixo); as oblíquas veem até o horizonte, são recortadas a ~8× a altura e só entram no total "incluindo oblíquas".

### Áreas de referência
Em **Áreas de referência → importar**, carregue o polígono da propriedade, talhão ou área de supressão (KML, KMZ ou GeoJSON). Fica guardado no aparelho e é aplicado a todo voo que passar por ele: área em hectares, quanto foi fotografado (%) e quais fotos caíram dentro ou fora.

### Relatório PDF
O botão **Relatório PDF** de cada voo gera, no próprio iPhone, um relatório A4 com: mapa sobre imagem de satélite (trajetória, fotos numeradas, área fotografada, áreas de referência, escala e norte), resumo do voo, perfil de altura, tabela de fotos com UTM, vídeos, notas de método, assinatura do responsável técnico (configurável em ⚙︎) e anexo fotográfico com as fotos da galeria (2 por página).

O botão **Relatório Word** gera o mesmo relatório em `.docx`, para editar à vontade: usa os estilos do Word (Título, Título 1, Legenda, Notes…), então mudar a fonte ou a cor de um estilo muda o documento inteiro; as tabelas são tabelas de verdade e o mapa, o perfil e as fotos são imagens que podem ser trocadas ou redimensionadas.

### Altitude no KML
- **Absoluta (padrão):** elevação do terreno no ponto de decolagem (Open-Meteo) + altura do drone. Representa corretamente o voo em terreno acidentado.
- **Relativa ao solo:** altura do drone aplicada sobre o terreno de cada ponto (erra em morros).
- **Colada no chão:** só o traçado 2D.

A altura registrada pela DJI é barométrica e relativa à decolagem.

## Observações técnicas
- Leitura dos logs: [dji-log-parser](https://github.com/lvauvillier/dji-log-parser) (MIT), compilado em WebAssembly e incluído em `docs/vendor/`.
- Fotos: evento de disparo único registrado pela câmera. Fotos em intervalo/panorama/AEB podem aparecer como vários disparos ou não aparecer, conforme o modelo. Logs muito antigos às vezes não trazem eventos de câmera.
- Sentido do deslocamento = direção da velocidade em relação ao solo; proa = para onde o nariz aponta (diferem em voos laterais ou de ré).
- Velocidade vertical positiva = subindo.
- Ao alterar o app, aumente `VERSION` em `docs/sw.js` para o iPhone baixar a nova versão.
