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
	// Incluímos o 'role' no token para uso futuro
	return jwt.sign(
		{ id: user.id, phone: user.phone, role: user.role },
		JWT_SECRET,
		{
			expiresIn: '8h', // Token de sessão
		}
	);
};

// --- Endpoints de Autenticação ---

/**
 * @route   POST /register
 * @desc    Registra um novo usuário (Híbrido) ou reenvia código para usuário pendente.
 * @body    { "phone": "+55...", "role": "DRIVER" | "PASSENGER", "email": "(opcional)", "password": "(opcional)" }
 */
app.post('/register', async (req, res) => {
	const { phone, email, password, role } = req.body;

	if (!phone) {
		return res.status(400).send({ error: 'Phone number is required.' });
	}
	// ... (outras validações de role e password) ...
	if (role && role !== 'DRIVER' && role !== 'PASSENGER') {
		return res.status(400).send({ error: 'Invalid role.' });
	}
	if (password && !email) {
		return res
			.status(400)
			.send({ error: 'Email is required when setting a password.' });
	}

	try {
		// 1. Verifique se o usuário já existe
		const existingUser = await prisma.user.findUnique({
			where: { phone },
		});

		if (existingUser) {
			// 2.A. Se o usuário existe e está ATIVO, ele não pode se registrar novamente.
			if (existingUser.status === 'ACTIVE') {
				return res
					.status(409)
					.send({ error: 'Phone number already registered.' });
			} else {
				// 2.B. Se o usuário existe mas está PENDENTE, apenas reenvie o código.
				await axios.post(`${SMS_AUTH_URL}/sms/send-code`, { phone });

				// Retorne 200 OK (não 201 Created)
				return res.status(200).send({
					message: 'User is pending verification. A new SMS has been sent.',
					userId: existingUser.id,
				});
			}
		}

		// 3. Se o usuário não existe, crie um novo (fluxo normal)
		let hashedPassword = null;
		if (password) {
			hashedPassword = await bcrypt.hash(password, 10);
		}

		const newUser = await prisma.user.create({
			data: {
				phone,
				email: email ? email.toLowerCase() : null,
				password: hashedPassword,
				status: 'PENDING_VERIFICATION',
				role: role || 'PASSENGER',
			},
		});

		// 4. Envie o SMS de verificação
		await axios.post(`${SMS_AUTH_URL}/sms/send-code`, { phone });

		res.status(201).send({
			message: 'User pre-registered. Verification SMS sent.',
			userId: newUser.id,
		});
	} catch (error) {
		// Este 'catch' agora só pegará erros de email duplicado (P2002) ou erros inesperados
		if (error.code === 'P2002') {
			return res.status(409).send({ error: 'Email already exists.' });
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
	if (user) {
		try {
			await axios.post(`${SMS_AUTH_URL}/sms/send-code`, { phone });
		} catch (smsError) {
			console.error('SMS Send Error on Login:', smsError);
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

	const user = await prisma.user.findUnique({ where: { phone } });
	if (!user) {
		return res.status(401).send({ error: 'Invalid code or phone number.' });
	}

	try {
		await axios.post(`${SMS_AUTH_URL}/sms/verify-code`, { phone, code });
	} catch (error) {
		// Log detalhado do erro do serviço de SMS
		console.error(
			'Error from SMS service during verification:',
			error.response ? error.response.data : error.message
		);
		return res.status(401).send({ error: 'Invalid code or phone number.' });
	}

	if (user.status !== 'ACTIVE') {
		await prisma.user.update({
			where: { phone },
			data: { status: 'ACTIVE' },
		});
		// Atualiza a variável local 'user' para incluir o novo status
		user.status = 'ACTIVE';
	}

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
		req.user = decoded; // Salva { id, phone, role } na requisição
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
				role: true, // Retorna o role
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

// --- Rotas de Viagens (Trips) ---

/**
 * @route   POST /trips
 * @desc    Cria uma nova viagem (Apenas para DRIVER)
 * @access  Private (DRIVER)
 */
app.post('/trips', authMiddleware, async (req, res) => {
    // 1. Autorização: Apenas DRIVERs podem criar viagens
    if (req.user.role !== 'DRIVER') {
        return res.status(403).send({ error: 'Only drivers can create trips.' });
    }

    // 2. Validação de Input
    const { origin, destination, departureTime, availableSeats, allowsPackages } = req.body;
    if (!origin || !destination || !departureTime || !availableSeats) {
        return res.status(400).send({ error: 'Missing required fields: origin, destination, departureTime, availableSeats.' });
    }

    // Validação de tipo e formato (básico)
    if (typeof availableSeats !== 'number' || availableSeats <= 0) {
        return res.status(400).send({ error: 'availableSeats must be a positive number.' });
    }
    const departure = new Date(departureTime);
    if (isNaN(departure.getTime()) || departure <= new Date()) {
        return res.status(400).send({ error: 'departureTime must be a valid date in the future.' });
    }

    try {
        // 3. Criação no Banco de Dados
        const newTrip = await prisma.trip.create({
            data: {
                origin,
                destination,
                departureTime: departure,
                availableSeats,
                allowsPackages: !!allowsPackages, // Garante que seja um booleano
                driverId: req.user.id, // Associa ao motorista logado
            },
        });

        // 4. Resposta de Sucesso
        res.status(201).send(newTrip);

    } catch (error) {
        console.error('Error creating trip:', error);
        res.status(500).send({ error: 'Failed to create trip.' });
    }
});

/**
 * @route   GET /trips
 * @desc    Lista todas as viagens disponíveis com filtros (apenas para usuários logados)
 * @access  Private (PASSENGER ou DRIVER)
 * @query   ?origin=...&destination=...&departureDate=YYYY-MM-DD
 */
app.get('/trips', authMiddleware, async (req, res) => {
    const { origin, destination, departureDate } = req.query;

    const where = {};
    if (origin) {
        where.origin = { contains: origin, mode: 'insensitive' }; // Busca case-insensitive
    }
    if (destination) {
        where.destination = { contains: destination, mode: 'insensitive' };
    }
    if (departureDate) {
        const date = new Date(departureDate);
        if (isNaN(date.getTime())) {
            return res.status(400).send({ error: 'Invalid departureDate format. Use YYYY-MM-DD.' });
        }
        // Filtra por dia inteiro, ignorando a hora
        where.departureTime = {
            gte: new Date(date.getFullYear(), date.getMonth(), date.getDate()),
            lt: new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1),
        };
    }

    try {
        const trips = await prisma.trip.findMany({
            where,
            orderBy: {
                departureTime: 'asc', // Ordena as viagens por horário de partida
            },
        });

        res.status(200).send(trips);
    } catch (error) {
        console.error('Error fetching trips:', error);
        res.status(500).send({ error: 'Failed to fetch trips.' });
    }
});

/**
 * @route   GET /trips/:tripId
 * @desc    Busca os detalhes de uma única viagem, incluindo o telefone do motorista
 * @access  Private (PASSENGER ou DRIVER)
 */
app.get('/trips/:tripId', authMiddleware, async (req, res) => {
    const { tripId } = req.params;

    try {
        const trip = await prisma.trip.findUnique({
            where: {
                id: tripId,
            },
            include: {
                driver: {
                    select: {
                        id: true,
                        phone: true, // Inclui o telefone do motorista para o "match"
                    },
                },
            },
        });

        if (!trip) {
            return res.status(404).send({ error: 'Trip not found.' });
        }

        res.status(200).send(trip);
    } catch (error) {
        console.error('Error fetching trip details:', error);
        res.status(500).send({ error: 'Failed to fetch trip details.' });
    }
});

/**
 * @route   POST /trips/:tripId/rate
 * @desc    Adiciona uma avaliação a uma viagem (Apenas para PASSENGER)
 * @access  Private (PASSENGER)
 * @body    { "score": 5, "comment": "Ótima viagem!" }
 */
app.post('/trips/:tripId/rate', authMiddleware, async (req, res) => {
    // 1. Autorização: Apenas PASSENGERs podem avaliar
    if (req.user.role !== 'PASSENGER') {
        return res.status(403).send({ error: 'Only passengers can rate trips.' });
    }

    const { tripId } = req.params;
    const { score, comment } = req.body;
    const reviewerId = req.user.id;

    // 2. Validação de Input
    if (!score || typeof score !== 'number' || score < 1 || score > 5) {
        return res.status(400).send({ error: 'Score must be a number between 1 and 5.' });
    }

    try {
        // 3. Validação de Regra de Negócio
        const trip = await prisma.trip.findUnique({
            where: { id: tripId },
        });

        if (!trip) {
            return res.status(404).send({ error: 'Trip not found.' });
        }

        if (trip.driverId === reviewerId) {
            return res.status(403).send({ error: 'Drivers cannot rate their own trips.' });
        }
        
        const existingRating = await prisma.rating.findFirst({
            where: {
                tripId: tripId,
                reviewerId: reviewerId,
            }
        });
        if (existingRating) {
            return res.status(409).send({ error: 'You have already rated this trip.' });
        }

        // 4. Criação no Banco de Dados
        const newRating = await prisma.rating.create({
            data: {
                score,
                comment,
                tripId: tripId,
                reviewerId: reviewerId,
                ratedUserId: trip.driverId, // Avaliação é para o motorista da viagem
            },
        });

        // 5. Resposta de Sucesso
        res.status(201).send(newRating);

    } catch (error) {
        if (error.code === 'P2002') {
             return res.status(409).send({ error: 'You have already rated this trip.' });
        }
        console.error('Error creating rating:', error);
        res.status(500).send({ error: 'Failed to create rating.' });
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
