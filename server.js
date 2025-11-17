const express = require('express');
const bodyParser = require('body-parser');
const axios = require('axios');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { PrismaClient } = require('@prisma/client');

const app = express();
app.use(bodyParser.json());

const prisma = new PrismaClient();

// --- Configuração (lendo do .env) ---
const SMS_AUTH_URL = process.env.SMS_AUTH_URL;
const JWT_SECRET = process.env.JWT_SECRET;
const PORT = process.env.PORT || 8080;

if (!SMS_AUTH_URL || !JWT_SECRET) {
	console.error('FATAL ERROR: Missing SMS_AUTH_URL or JWT_SECRET in .env');
	process.exit(1);
}

// --- Funções Auxiliares ---
const generateJwtToken = (user) => {
	return jwt.sign({ id: user.id, phone: user.phone }, JWT_SECRET, {
		expiresIn: '8h', // Token de sessão
	});
};

// --- Endpoints de Autenticação ---

/**
 * @route   POST /register
 *@desc    Registra um novo usuário (Híbrido)
 * @body    { "phone": "+55...", "email": "(opcional)", "password": "(opcional)" }
 */
app.post('/register', async (req, res) => {
	const { phone, email, password } = req.body;

	if (!phone) {
		return res.status(400).send({ error: 'Phone number is required.' });
	}

	// Regra: Se fornecer senha, o email é obrigatório
	if (password && !email) {
		return res
			.status(400)
			.send({ error: 'Email is required when setting a password.' });
	}

	try {
		let hashedPassword = null;
		if (password) {
			hashedPassword = await bcrypt.hash(password, 10);
		}

		// Tenta criar o usuário (status PENDING)
		const newUser = await prisma.user.create({
			data: {
				phone,
				email: email ? email.toLowerCase() : null,
				password: hashedPassword,
				status: 'PENDING_VERIFICATION', // Todos começam pendentes
			},
		});

		// 1. (AÇÃO) Chamar o microserviço SMS-Auth para enviar o código
		await axios.post(`${SMS_AUTH_URL}/sms/send-code`, { phone });

		res.status(201).send({
			message: 'User pre-registered. Verification SMS sent.',
			userId: newUser.id,
		});
	} catch (error) {
		if (error.code === 'P2002') {
			return res.status(409).send({ error: 'Phone or email already exists.' });
		}
		console.error('Error registering user:', error);
		res.status(500).send({ error: 'Failed to register user.' });
	}
});

/**
 * @route   POST /login/sms/request
 * @desc    (Login Primário - Passo 1) Pede um código de login via SMS
 * @body    { "phone": "+55..." }
 */
app.post('/login/sms/request', async (req, res) => {
	const { phone } = req.body;

	const user = await prisma.user.findUnique({ where: { phone } });

	// Importante: Não informe se o usuário existe ou não (segurança).
	// Apenas envie o SMS se o usuário existir.
	if (user) {
		try {
			await axios.post(`${SMS_AUTH_URL}/sms/send-code`, { phone });
		} catch (smsError) {
			console.error('SMS Send Error on Login:', smsError);
			// Não bloqueie o fluxo, apenas log o erro
		}
	}

	res.status(200).send({
		message: 'If your number is registered, you will receive a code.',
	});
});

/**
 * @route   POST /login/sms/verify
 * @desc    (Login Primário - Passo 2) Valida o código SMS e retorna o JWT
 * @body    { "phone": "+55...", "code": "123456" }
 */
app.post('/login/sms/verify', async (req, res) => {
	const { phone, code } = req.body;

	if (!phone || !code) {
		return res.status(400).send({ error: 'Phone and code are required.' });
	}

	// 1. Verifica se o usuário existe e está ativo
	const user = await prisma.user.findUnique({ where: { phone } });
	if (!user) {
		return res.status(401).send({ error: 'Invalid code or phone number.' });
	}

	// 2. (AÇÃO) Chamar o SMS-Auth para verificar o código
	try {
		await axios.post(`${SMS_AUTH_URL}/verify-code`, { phone, code });
	} catch (error) {
		// Se o SMS-Auth der erro (código inválido/expirado)
		return res.status(401).send({ error: 'Invalid code or phone number.' });
	}

	// 3. (IMPORTANTE) Atualiza o status do usuário para ATIVO
	// Isso unifica o fluxo: tanto o registro quanto o login ativam a conta
	if (user.status !== 'ACTIVE') {
		await prisma.user.update({
			where: { phone },
			data: { status: 'ACTIVE' },
		});
	}

	// 4. Gera e retorna o Token JWT
	const token = generateJwtToken(user);
	res.status(200).send({ token });
});

/**
 * @route   POST /login/password
 * @desc    (Login Secundário) Login com Email/Senha
 * @body    { "email": "...", "password": "..." }
 */
app.post('/login/password', async (req, res) => {
	const { email, password } = req.body;

	if (!email || !password) {
		return res.status(400).send({ error: 'Email and password are required.' });
	}

	try {
		const user = await prisma.user.findUnique({
			where: { email: email.toLowerCase() },
		});

		if (!user || !user.password) {
			return res.status(401).send({ error: 'Invalid credentials.' });
		}

		if (user.status !== 'ACTIVE') {
			return res.status(403).send({ error: 'Account not verified.' });
		}

		const isMatch = await bcrypt.compare(password, user.password);
		if (!isMatch) {
			return res.status(401).send({ error: 'Invalid credentials.' });
		}

		const token = generateJwtToken(user);
		res.status(200).send({ token });
	} catch (error) {
		console.error('Login error:', error);
		res.status(500).send({ error: 'Internal server error' });
	}
});

// --- Middleware e Rotas Protegidas ---

const authMiddleware = (req, res, next) => {
	const authHeader = req.headers['authorization'];
	const token = authHeader && authHeader.split(' ')[1]; // "Bearer <token>"

	if (!token) {
		return res.status(401).send({ error: 'No token provided.' });
	}

	try {
		const decoded = jwt.verify(token, JWT_SECRET);
		req.user = decoded; // Salva { id, phone } na requisição
		next();
	} catch (error) {
		res.status(401).send({ error: 'Invalid or expired token.' });
	}
};

/**
 * @route   GET /me
 * @desc    Busca dados do usuário logado (Rota Protegida)
 */
app.get('/me', authMiddleware, async (req, res) => {
	try {
		const user = await prisma.user.findUnique({
			where: { id: req.user.id },
			select: {
				id: true,
				email: true,
				phone: true,
				status: true,
				createdAt: true,
			},
		});

		if (!user) {
			return res.status(404).send({ error: 'User not found.' });
		}
		res.status(200).send(user);
	} catch (error) {
		res.status(500).send({ error: 'Error fetching user data.' });
	}
});

// --- Iniciar o Servidor ---
const server = app.listen(PORT, () => {
	console.log(`Auth-API (Projeto 2) rodando na porta ${PORT}`);
});

process.on('SIGTERM', () => {
	server.close(() => {
		prisma.$disconnect();
	});
});
