const fs = require("fs");
const path = require("path");

// Caminhos dos ficheiros (ajusta se necessário)
const inputFile = path.join(__dirname, "feeds.json"); // ou o teu ficheiro JSON bruto se já o converteste
const outputFile = path.join(__dirname, "feeds.json");

console.log("🚀 A iniciar a otimização do índice para o gtfs-by-stop...");

// 1. Função para limpar e mapear apenas o que o teu front-end precisa
function filterAndMapFeeds(rawFeeds) {
  return rawFeeds
    .filter((feed) => {
      // Regra 1: Apenas GTFS Estático (ignorar gtfs_rt que não serve para horários offline)
      const isStaticGTFS = feed.data_type === "gtfs";

      // Regra 2: Apenas feeds ativos
      const isActive = feed.status === "active";

      // Regra 3: Garantir que existe um URL válido para download
      const hasUrl = !!(feed["urls.direct_download"] || feed["urls.latest"]);

      return isStaticGTFS && isActive && hasUrl;
    })
    .map((feed) => {
      // Mapeamento cirúrgico para bater certo com o teu index-agency-search
      return {
        id: feed.id,
        p: (feed.provider || "").trim(), // feed.p (Provider)
        n: (feed.name || "").trim(), // feed.n (Name)
        m: (feed["location.municipality"] || "").trim(), // feed.m (Municipality)
        s: (feed["location.subdivision_name"] || "").trim(), // feed.s (Subdivision / Distrito / Estado)
        c: (feed["location.country_code"] || "").trim(), // feed.c (Country Code)
        u: feed["urls.direct_download"] || feed["urls.latest"], // feed.u (O URL que o teu CLI vai sacar)
      };
    });
}

// 2. Processamento (Exemplo a ler caso tenhas convertido o CSV para JSON bruto primeiro)
// Dica: Se leres direto de um JSON bruto de 6000 linhas:
try {
  // NOTA: Se o teu ficheiro de entrada for o CSV bruto, podes convertê-lo rapidamente para JSON
  // ou usar este bloco caso já tenhas o array de objetos JSON que colaste acima.
  const rawData = fs.readFileSync(path.join(__dirname, "feeds.json"), "utf8");
  const rawFeeds = JSON.parse(rawData);

  const optimizedFeeds = filterAndMapFeeds(rawFeeds);

  // Guardar o ficheiro final super comprimido
  fs.writeFileSync(outputFile, JSON.stringify(optimizedFeeds), "utf8");

  console.log(`\n✅ Sucesso absoluto!`);
  console.log(`📦 Feeds brutos analisados: ${rawFeeds.length}`);
  console.log(`✨ Feeds limpos e otimizados: ${optimizedFeeds.length}`);
  console.log(`💾 Ficheiro guardado em: ${outputFile}`);
} catch (error) {
  console.error("❌ Erro ao processar os dados:", error.message);
}
