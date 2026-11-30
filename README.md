# Galeria — GitHub Pages + Google Drive

## Estrutura do Google Drive

A pasta compartilhada `galeria` deve conter uma subpasta por evento. Coloque as fotografias diretamente dentro da pasta do evento:

```text
galeria/                         (pasta compartilhada pública)
├── casamento-da-fulana/
│   ├── foto-001.jpg
│   └── foto-002.jpg
└── aniversario-do-joao/
    ├── foto-001.jpg
    └── foto-002.jpg
```

A pasta raiz precisa estar compartilhada como **Qualquer pessoa com o link — Leitor**. As fotos devem ser imagens armazenadas no Drive; documentos do Google não são listados.

## Arquivos

- `index.html`: lista de eventos (capas carregadas aos poucos).
- `404.html`: visualizador de um evento (o GitHub Pages usa esta página para `/galeria/nome-da-pasta`).
- `app.css` e `app.js`: visual e lógica compartilhados pelas duas páginas.
- `config.js`: chave da API e ID da pasta raiz.

## Cache e carregamento

- A lista de eventos e de fotos fica salva no navegador (localStorage). Na segunda visita a galeria abre na hora e atualiza em segundo plano; se algo mudou no Drive, a lista é refeita sem perder a foto atual.
- As miniaturas e os arquivos originais já carregados ficam em um cache persistente no IndexedDB do navegador. Ao voltar à mesma galeria, o site reutiliza esses arquivos sem baixá-los novamente. O cache identifica alterações pela data de modificação do Drive e remove primeiro os arquivos menos usados quando ultrapassa aproximadamente 700 MB. O navegador ainda pode limpar dados do site por falta de espaço ou pelas configurações do usuário.
- As fotos recebem uma miniatura pequena e borrada como placeholder; em seguida, a foto original é carregada diretamente, sem exibir uma versão intermediária. O placeholder usa o mesmo ajuste (cover ou contain) da foto final, preservando exatamente seu enquadramento e suas proporções. A foto atual e as vizinhas têm prioridade.
- O original da foto atual e das vizinhas é carregado como arquivo (Blob) e mantido temporariamente em memória; os demais originais não ficam acumulados.
- Fotos com formato muito diferente da tela aparecem inteiras sobre um fundo borrado; as demais preenchem a tela.

## Publicação

1. Extraia estes arquivos na raiz do repositório `galeria`.
2. No GitHub, abra **Settings → Pages**.
3. Em **Build and deployment**, selecione **Deploy from a branch**, branch `main` e pasta `/ (root)`.
4. Aguarde a publicação. O endereço será `https://pablosantostl.github.io/galeria/`.

## Chave da API

A chave e o ID da pasta raiz estão em `config.js`. A chave de API é usada no navegador e, portanto, ficará visível no código publicado. Isso é esperado para esta arquitetura sem servidor: **restrinja a chave no Google Cloud**.

- Restrição de aplicativo: **Sites**.
- Referenciador permitido: `https://pablosantostl.github.io/*`.
- Restrição de API: somente **Google Drive API**.
- Confirme que a Google Drive API está ativada no projeto da chave.

Não use uma chave sem essas restrições. Caso gere outra chave, substitua o valor de `apiKey` em `config.js`.

## URLs

- Lista de eventos: `https://pablosantostl.github.io/galeria/`
- Evento: `https://pablosantostl.github.io/galeria/nome-da-pasta`

O nome da pasta vira o slug da URL (acentos removidos, espaços convertidos em hífens). Cada pasta criada na raiz compartilhada aparece automaticamente na página inicial.

## Datas e downloads

A galeria usa, nesta ordem: data de captura EXIF fornecida pelo Drive, data reconhecida no nome do arquivo e data de modificação do arquivo no Drive. A foto original é carregada do Drive para o navegador. O botão de download só é habilitado depois que o arquivo original termina de carregar e baixa diretamente o Blob já recebido, sem fazer uma segunda requisição ao Drive.
