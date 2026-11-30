# Galeria de Eventos

Uma galeria web para organizar e compartilhar fotografias de eventos em uma experiência simples, elegante e responsiva. As imagens ficam organizadas por evento e podem ser visualizadas diretamente pelo navegador, tanto no celular quanto no computador.

## Recursos

- **Galerias por evento:** fotografias organizadas em coleções independentes.
- **Visualização completa:** cada fotografia mantém sua proporção original, sem cortes para preencher a tela.
- **Apresentação fluida:** carregamento com transições suaves e um fundo visual que acompanha a fotografia atual.
- **Navegação simples:** toques e gestos em dispositivos móveis, além de controles e atalhos no computador.
- **Download das fotografias:** acesso ao arquivo original depois que ele estiver carregado.
- **Experiência responsiva:** interface adaptada a diferentes tamanhos de tela.

## Como o projeto funciona

As fotografias são organizadas em pastas no Google Drive, com uma pasta para cada evento. A aplicação consulta essas coleções e monta automaticamente a página de cada evento.

O projeto é uma aplicação web estática, desenvolvida com tecnologias nativas da web e integrada ao Google Drive para obter as fotografias.

## Tecnologias

- HTML5
- CSS3
- JavaScript
- Google Drive API
- Armazenamento local do navegador para melhorar o carregamento em visitas futuras

## Estrutura

```text
.
├── index.html   # entrada e listagem dos eventos
├── 404.html     # visualizador das fotografias de um evento
├── app.css      # apresentação visual e responsividade
├── app.js       # comportamento da galeria
├── config.js    # configuração da conexão com o acervo
└── README.md    # apresentação do projeto
```

## Privacidade

A disponibilidade das fotografias depende das permissões configuradas no Google Drive. Quando o acervo é compartilhado publicamente, qualquer pessoa que tenha acesso ao link pode visualizar as imagens. Utilize a galeria somente com conteúdo autorizado para esse tipo de compartilhamento.
