# 1. Use uma imagem base oficial do Node
FROM node:18-alpine

# 2. Defina o diretório de trabalho dentro do container
WORKDIR /app

# 3. Copie os arquivos de dependência
COPY package*.json ./

# 4. Instale as dependências
RUN npm install

# 5. Copie o resto do código-fonte do seu app
COPY . .

# 6. (A CORREÇÃO) Forneça uma URL falsa para o build
#    Esta variável só existe durante o 'RUN' abaixo.
ENV DATABASE_URL="postgresql://dummy:dummy@dummy:5432/dummy"
RUN npx prisma generate

# 7. Exponha a porta que seu app usa
EXPOSE 8080

# 8. O comando para iniciar seu app
#    Quando o container rodar, o docker-compose irá
#    sobreescrever a DATABASE_URL com a URL real do .env
CMD ["node", "server.js"]